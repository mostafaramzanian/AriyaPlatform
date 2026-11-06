import { Prisma } from '../../generated/correspondence-client';

/**
 * THE LETTER ACCESS PREDICATE, IN ONE PLACE, FOR EVERY READER.
 *
 * WHY THIS FILE EXISTS (PHASE SEARCH-CORRESPONDENCE-1)
 * ---------------------------------------------------
 * `CorrespondenceService` already owned exactly one authorization rule for reading a letter, and
 * Global Search needs that SAME rule at query time. Copying it into the search adapter is the one
 * mistake this phase must not make: two implementations of "may this caller see this letter" drift,
 * and the drift is invisible — the search index is not the authority, so a copy that widened the rule
 * would surface letters their own detail page refuses, while a copy that narrowed it would silently
 * hide real results.
 *
 * So the predicate MOVED here — it is a pure function of a resolved scope, with no database, no
 * request and no Nest dependency — and `CorrespondenceService.visibleLetterWhere` now delegates to it.
 * The lists, the bounded correspondence search, the attachment and signature services (through
 * `visiblePredicateFor`) and the Global Search adapter therefore evaluate the SAME code, and a future
 * change to the rule changes every one of them or none of them.
 *
 * WHAT THE RULE IS, UNCHANGED FROM THE SERVICE IT CAME FROM
 * --------------------------------------------------------
 *   participant edges — sender, any recipient row (TO/CC/BCC), any referral target;
 *   PLUS, for a caller holding `correspondence.manage`, the tenant-wide view of ordinary letters —
 *   extended to CONFIDENTIAL/SECRET only when the caller ALSO holds
 *   `correspondence.confidential.read`.
 *
 * Tenant is part of every branch, so the predicate can never leak across tenants, and `canManage`
 * alone never opens محرمانه/سری content.
 */

/**
 * The caller's resolved correspondence scope. `tenantId` is non-nullable: a letter without an
 * organization has no directory to address and no archive to live in, so a caller with no tenant has
 * no scope at all (the resolver refuses before this type is constructed).
 */
export interface CorrScope {
  userId: string;
  tenantId: string;
  canManage: boolean;
  canReadConfidential: boolean;
  canWriteConfidential: boolean;
}

/**
 * The letter access predicate: which letters may this scope SEE.
 *
 * NOT tenant-optional, NOT deleted-optional, and deliberately IDENTICAL to the predicate the HTTP
 * lists use. Callers that must also exclude trashed rows state that separately
 * (`activeVisibleLetterWhere`), because "which letters may I read" and "which letters still exist for
 * me" are two facts and folding the second into the first would change every existing list.
 */
export function visibleLetterWhere(scope: CorrScope): Prisma.LetterWhereInput {
  const participantBranches: Prisma.LetterWhereInput[] = [
    { senderId: scope.userId },
    { recipients: { some: { userId: scope.userId } } },
    { referrals: { some: { toUserId: scope.userId } } },
  ];

  if (scope.canManage) {
    // Tenant-wide ordinary letters; confidential ones additionally require
    // correspondence.confidential.read.
    return {
      tenantId: scope.tenantId,
      OR: [
        ...participantBranches,
        {
          classification: {
            in: scope.canReadConfidential ? ['NORMAL', 'CONFIDENTIAL', 'SECRET'] : ['NORMAL'],
          },
        },
      ],
    };
  }

  return { tenantId: scope.tenantId, OR: participantBranches };
}

/**
 * The SAME predicate, restricted to rows that are not in the trash.
 *
 * WHY IT IS A SEPARATE FUNCTION RATHER THAN A CHANGE TO THE RULE. `Letter.deletedAt` soft-deletes a
 * DRAFT into the centralized Trash; the lists, the summaries and the search page add `deletedAt: null`
 * themselves, and this phase does not alter that. Ordinary Global Search is a "normal list" in exactly
 * that sense — a trashed draft must not be discoverable — so the search reader composes the two facts
 * here, once, instead of restating the access rule.
 */
export function activeVisibleLetterWhere(scope: CorrScope): Prisma.LetterWhereInput {
  return { AND: [visibleLetterWhere(scope), { deletedAt: null }] };
}
