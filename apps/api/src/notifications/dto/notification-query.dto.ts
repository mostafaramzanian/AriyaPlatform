import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';

/**
 * Phase 49E: Notification Center list query.
 *
 * Mirrors DirectoryQueryDto (Phase 49D-1) exactly: `{ cursor, limit }` in,
 * `{ items, hasMore }` out. The global ValidationPipe runs with `whitelist` +
 * `forbidNonWhitelisted`, so any other query parameter — notably `userId` or
 * `tenantId` — is rejected rather than silently honoured. Recipient and tenant
 * scope come exclusively from the authenticated identity.
 *
 * `limit` is capped (not rejected) at 100 by the service, so an oversized
 * request is bounded instead of failing.
 */
export class NotificationQueryDto {
  /** Id of the last item on the previous page. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;

  /**
   * Optional read-state filter. Deliberately a closed set of two values rather
   * than a generic query language.
   */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsIn(['unread', 'read'])
  state?: 'unread' | 'read';

  /**
   * Optional module/source filter. Values are producer-side `sourceType`
   * identifiers (e.g. `check-request`, `leave`, `announcement`), not a free
   * text search — a long value is rejected, an unknown one simply matches
   * nothing.
   */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(64)
  sourceType?: string;

  /**
   * Free-text filter over title, body and sourceId (case-insensitive contains).
   * Bounded so a giant needle cannot turn into an expensive scan.
   */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(100)
  q?: string;

  /** Sort direction over `createdAt` — newest first by default. */
  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';
}
