import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class AnnouncementQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  pageSize: number = 10;

  // Management register filters — ignored on the ordinary feed, which keeps
  // its own visibility predicate. Server-side, so pagination and the status
  // tabs can never disagree about the register's totals.
  @IsOptional()
  @IsIn(['DRAFT', 'PUBLISHED', 'ARCHIVED'])
  status?: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';

  @IsOptional()
  @IsIn(['ALL', 'USERS', 'GROUPS'])
  audienceMode?: 'ALL' | 'USERS' | 'GROUPS';

  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @IsOptional()
  @IsIn(['newest', 'oldest'])
  sort?: 'newest' | 'oldest';
}

export class ReadReportQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  pageSize: number = 20;

  @IsOptional()
  @IsIn(['all', 'read', 'unread'])
  filter: 'all' | 'read' | 'unread' = 'all';

  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;
}

export class WriteAnnouncementDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(180)
  title!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(10000)
  body!: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  startsAt?: string | null;

  @IsOptional()
  @IsISO8601({ strict: true })
  endsAt?: string | null;

  /**
   * Jalali window (mirror of the reminder contract): `startsAtJalali` is a
   * `YYYY/MM/DD` date in Latin digits, `startsAtTime` a 24h `HH:mm` wall clock in
   * `Asia/Tehran`. When a Jalali date is present it wins over the ISO field and
   * the instant is derived server-side — the client never does calendar math.
   * Missing time defaults: start → `00:00`, end → `23:59`.
   */
  @IsOptional()
  @Matches(/^\d{4}\/\d{2}\/\d{2}$/, {
    message: 'startsAtJalali must be a Jalali date in YYYY/MM/DD form using Latin digits',
  })
  startsAtJalali?: string | null;

  @IsOptional()
  @Matches(/^\d{4}\/\d{2}\/\d{2}$/, {
    message: 'endsAtJalali must be a Jalali date in YYYY/MM/DD form using Latin digits',
  })
  endsAtJalali?: string | null;

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'startsAtTime must be HH:mm in 24-hour form' })
  startsAtTime?: string | null;

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'endsAtTime must be HH:mm in 24-hour form' })
  endsAtTime?: string | null;

  @IsOptional()
  @IsIn(['ALL', 'USERS', 'GROUPS'])
  audienceMode?: 'ALL' | 'USERS' | 'GROUPS';

  @IsOptional()
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  audienceUserIds?: string[];

  @IsOptional()
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  audienceGroupKeys?: string[];
}

export class EditAnnouncementDto extends WriteAnnouncementDto {
  @IsInt()
  @Min(1)
  version!: number;
}

export class TransitionAnnouncementDto {
  @IsIn(['PUBLISHED', 'ARCHIVED'])
  status!: 'PUBLISHED' | 'ARCHIVED';

  @IsInt()
  @Min(1)
  version!: number;
}
