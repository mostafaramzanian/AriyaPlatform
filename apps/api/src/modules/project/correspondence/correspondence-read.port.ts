export const PROJECT_CORRESPONDENCE_READ = 'PROJECT_CORRESPONDENCE_READ';

/**
 * PM→Correspondence read port. The bridges implementation calls
 * `CorrespondenceService.getLetter(userId, letterId)` — the canonical,
 * visibility-enforcing read (sender/TO/CC/manager; BCC identities filtered).
 * PM never reads `correspondence_db` directly and never re-implements
 * the letter's own authorization: a letter the actor cannot see is
 * simply not returned to them, even when a link exists.
 */
export interface ProjectCorrespondenceRead {
  /**
   * Returns the projected letter the actor is allowed to see, or `null` when
   * the letter does not exist or the actor may not see it.
   */
  visibleLetter(userId: string, tenantId: string, letterId: string): Promise<Record<string, unknown> | null>;
}
