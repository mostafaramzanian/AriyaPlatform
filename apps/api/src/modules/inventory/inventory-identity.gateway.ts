import { Inject, Injectable } from '@nestjs/common';
import {
  USER_DIRECTORY,
  UserDirectoryContract,
  DirectoryUserProfile,
} from '../../platform/user-directory/user-directory.contract';

/**
 * RE-EXPORTED, NOT RE-DECLARED, and deliberately the ONLY name this module takes from
 * the platform contract — the same single-import rule `hr-identity.gateway.ts` and
 * `commerce-identity.gateway.ts` already document. `export type` is a compile-time
 * alias: no runtime import, so the emitted JavaScript is unchanged.
 */
export type { DirectoryUserProfile };

/**
 * THE ONE SURFACE THROUGH WHICH INVENTORY READS CORE IDENTITY.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Inventory owns `inventory_db` and cannot join Core's `"User"` table — there is no
 * cross-database foreign key, so `StockCount.createdByUserId` / `postedByUserId` are
 * plain opaque strings. Yet the counts register renders a person (the design's
 * «مسئول شمارش» column), and an id alone cannot produce a name. That name is a
 * rendering concern ONLY: the directory answers with an allowlisted projection —
 * first name, last name, avatar, job title, department — never an email, a role, a
 * permission or a credential-adjacent column, and this gateway does not widen it.
 *
 * A MISSING PROFILE IS A NORMAL STATE, NOT AN ERROR: machine-context rows store
 * `createdByUserId: 'system'`, and a person may have been deleted since — the map
 * simply has no entry for them and the caller renders a fallback.
 */
@Injectable()
export class InventoryIdentityGateway {
  constructor(@Inject(USER_DIRECTORY) private readonly directory: UserDirectoryContract) {}

  /**
   * The batched identity projection for a whole page of rows, keyed by id.
   *
   * ONE call for the page, never one per row: a 50-row count register that hydrated
   * its «مسئول شمارش» column one identity at a time would be 50 round trips into
   * another module's database from a single HTTP request.
   */
  async profilesFor(
    userIds: readonly (string | null | undefined)[]
  ): Promise<Map<string, DirectoryUserProfile>> {
    const unique = [
      ...new Set(userIds.filter((id): id is string => typeof id === 'string' && id.length > 0)),
    ];
    if (unique.length === 0) return new Map();

    const profiles = await this.directory.findProfiles(unique);
    return new Map(profiles.map((profile) => [profile.id, profile]));
  }
}
