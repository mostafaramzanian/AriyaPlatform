import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * PHASE 8.1: the ONE request body a visitor without a session may send to Aria.
 *
 * WHY THIS IS A SEPARATE CONTRACT FROM `LeadService.create`. `create` is an internal,
 * tenant-scoped write whose tenant comes from the authenticated principal. Everything a
 * public form can say is declared HERE, explicitly, because the bootstrap's global
 * `ValidationPipe` runs with `whitelist: true` and `forbidNonWhitelisted: true`: a field
 * that is not in this class is a 422, not a silently dropped value. That property is the
 * point — the form, the API and the `Lead` row can only agree on what is written down.
 *
 * EVERY FIELD BELOW HAS A COLUMN. `name`, `email`, `company`, `phone`, `industry`,
 * `companySize`, `modulesInterested` and `notes` are columns of `core_db."Lead"`; nothing
 * is accepted here that the database cannot keep, so no submission is quietly discarded.
 *
 * `leadSource` is an allow-list rather than a free string. It is the field the sales team
 * will filter by, and an open string would let the public web decide how a lead is
 * classified.
 */

export const PUBLIC_LEAD_SOURCES = [
  'website:request-demo',
  'website:contact',
  'website:newsletter',
] as const;

export type PublicLeadSource = (typeof PUBLIC_LEAD_SOURCES)[number];

/**
 * The size bands the public form offers. These are the SAME bands the marketing site's
 * existing `bookDemoFormSchema` (apps/web/src/lib/validation.ts) validates, so the two
 * sides cannot disagree about what a valid answer is.
 */
export const PUBLIC_LEAD_COMPANY_SIZES = ['1-10', '11-50', '51-200', '201-1000', '1000+'] as const;

export type PublicLeadCompanySize = (typeof PUBLIC_LEAD_COMPANY_SIZES)[number];

/**
 * The implementation timelines the public demo form offers — the same four values its
 * `bookDemoFormSchema` validates, so the form and the API cannot disagree about what a valid
 * answer is. An allow-list rather than free text because this is a field sales will segment by.
 */
export const PUBLIC_LEAD_TIMELINES = [
  'immediate',
  '1-3-months',
  '3-6-months',
  'exploring',
] as const;

export type PublicLeadTimeline = (typeof PUBLIC_LEAD_TIMELINES)[number];

const trimmed = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreatePublicLeadDto {
  /**
   * REQUIRED EXCEPT FOR A NEWSLETTER SUBSCRIPTION. `@ValidateIf` is what makes that true: for
   * `website:newsletter` the property is not validated at all, so its absence is accepted; for the
   * two forms that do collect it, absence and a one-character value are both rejected. The column
   * is nullable for the same reason — see `core_db."Lead".name`.
   */
  @ApiPropertyOptional({
    description: 'Full name. Required for demo requests and contact messages; omitted by a newsletter opt-in.',
    minLength: 2,
    maxLength: 100,
  })
  @ValidateIf(
    (dto: CreatePublicLeadDto) => dto.name !== undefined || dto.leadSource !== 'website:newsletter',
  )
  @Transform(trimmed)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name?: string;

  @ApiProperty({ description: 'Business email address', example: 'cto@example.com', maxLength: 255 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail()
  @MaxLength(255)
  email!: string;

  @ApiPropertyOptional({ description: 'Organisation name', maxLength: 100 })
  @Transform(trimmed)
  @IsOptional()
  @IsString()
  @MaxLength(100)
  company?: string;

  @ApiPropertyOptional({ description: 'Contact telephone number', maxLength: 30 })
  @Transform(trimmed)
  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;

  @ApiPropertyOptional({ description: 'Industry / sector', maxLength: 100 })
  @Transform(trimmed)
  @IsOptional()
  @IsString()
  @MaxLength(100)
  industry?: string;

  @ApiPropertyOptional({ description: 'Organisation size band', enum: PUBLIC_LEAD_COMPANY_SIZES })
  @Transform(trimmed)
  @IsOptional()
  @IsIn([...PUBLIC_LEAD_COMPANY_SIZES])
  companySize?: PublicLeadCompanySize;

  @ApiPropertyOptional({
    description: 'Modules or areas the prospect is interested in (mapped to Lead.modulesInterested)',
    maxLength: 500,
  })
  @Transform(trimmed)
  @IsOptional()
  @IsString()
  @MaxLength(500)
  modulesInterested?: string;

  @ApiPropertyOptional({
    description: 'Free-text message / additional details from the prospect (mapped to Lead.notes)',
    maxLength: 2000,
  })
  @Transform(trimmed)
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @ApiPropertyOptional({ description: 'Sender job title', maxLength: 100 })
  @Transform(trimmed)
  @IsOptional()
  @IsString()
  @MaxLength(100)
  jobTitle?: string;

  @ApiPropertyOptional({
    description: 'When the organisation intends to act (the bands the public demo form offers)',
    enum: PUBLIC_LEAD_TIMELINES,
  })
  @Transform(trimmed)
  @IsOptional()
  @IsIn([...PUBLIC_LEAD_TIMELINES])
  timeline?: PublicLeadTimeline;

  @ApiProperty({ description: 'Which public form produced this lead', enum: PUBLIC_LEAD_SOURCES })
  @Transform(trimmed)
  @IsIn([...PUBLIC_LEAD_SOURCES])
  leadSource!: PublicLeadSource;

  /**
   * HONEYPOT. A field no human sees (the form hides it visually and from assistive
   * technology) and no human fills. It is declared here so the whitelist does not turn a
   * bot's submission into a 422 — a bot that is told "validation failed" learns the shape
   * of the form, while a bot that is told "accepted" learns nothing. The controller
   * stores nothing when this is non-empty; see `PublicLeadController.create`.
   */
  @ApiPropertyOptional({ description: 'Honeypot; must be empty (bots fill it)', maxLength: 200 })
  @Transform(trimmed)
  @IsOptional()
  @IsString()
  @MaxLength(200)
  companyWebsite?: string;
}