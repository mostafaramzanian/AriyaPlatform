import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  COMMERCIAL_DOCUMENT_STATUSES,
  COMMERCIAL_DOCUMENT_TYPES,
  COMMERCIAL_LIMITS,
  type CommercialDocumentStatus,
  type CommercialDocumentType,
} from '../commercial-document.constants';

/**
 * PHASE 8.4 §9/§10: the contracts that ASK for a commercial document.
 *
 * WHAT IS ABSENT FROM EVERY ONE OF THEM, and it is the same absence as PHASE 8.2's selection DTOs: there is
 * no amount, no discount, no tax, no line, no total, no currency, no document number and no version. The
 * prices come from a snapshot the SERVER reads, the number from a sequence the database owns, and the
 * version from the document being superseded. A caller can therefore describe WHO the document is for and
 * HOW LONG it stays valid, and nothing else — the fields that would let it influence a printed figure are
 * not in the type.
 *
 * `validUntil` IS A DATE STRING, NOT AN INSTANT. A validity window is a day; accepting a timestamp would
 * invite a caller to believe a document expires at a minute they chose, and the column stores a DATE.
 *
 * EVERY STRING IS TRIMMED BEFORE IT IS VALIDATED, so `"  Acme  "` is the same customer as `"Acme"`, and a
 * field of spaces is an EMPTY field rather than a name — which `@IsString()` alone would miss.
 */

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** The shape every `validUntil` field accepts: an ISO calendar day. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** An id this deployment generates. Validated as TEXT rather than as a UUID: the id is a database fact, and a
 *  DTO that insisted on a shape the database does not enforce would refuse a legitimate row. */
const ID_MAX = 64;

/** The customer fields, in the form the create route needs them. */
class CommercialCustomerDto {
  @ApiPropertyOptional({ maxLength: COMMERCIAL_LIMITS.maxCustomerCompany })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(COMMERCIAL_LIMITS.maxCustomerCompany)
  customerCompany?: string;

  @ApiPropertyOptional({ maxLength: COMMERCIAL_LIMITS.maxCustomerEmail })
  @Transform(trim)
  @IsOptional()
  @IsEmail({}, { message: 'customerEmail must be an e-mail address' })
  @MaxLength(COMMERCIAL_LIMITS.maxCustomerEmail)
  customerEmail?: string;

  @ApiPropertyOptional({ maxLength: COMMERCIAL_LIMITS.maxCustomerPhone })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(COMMERCIAL_LIMITS.maxCustomerPhone)
  customerPhone?: string;

  @ApiPropertyOptional({ maxLength: COMMERCIAL_LIMITS.maxCustomerAddress })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(COMMERCIAL_LIMITS.maxCustomerAddress)
  customerAddress?: string;

  @ApiPropertyOptional({
    description: 'The customer-side reference for this offer; defaults to the snapshot’s lead reference',
    maxLength: COMMERCIAL_LIMITS.maxCustomerReference,
  })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(COMMERCIAL_LIMITS.maxCustomerReference)
  customerReference?: string;

  @ApiPropertyOptional({
    description: 'An operator’s note, printed on the document',
    maxLength: COMMERCIAL_LIMITS.maxNotes,
  })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(COMMERCIAL_LIMITS.maxNotes)
  notes?: string;

  @ApiPropertyOptional({
    description: 'The day validity ends, as an ISO date; omitted means this deployment’s configured window',
    example: '2026-12-31',
  })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @Matches(ISO_DATE, { message: 'validUntil must be an ISO date (YYYY-MM-DD)' })
  validUntil?: string;
}

/** `POST admin/commercial-documents` — a draft, from a snapshot the server reads by id. */
export class CreateCommercialDocumentDto extends CommercialCustomerDto {
  @ApiProperty({
    description: 'The pricing snapshot this document copies its prices from',
    maxLength: ID_MAX,
  })
  @Transform(trim)
  @IsString()
  @MaxLength(ID_MAX)
  estimateId!: string;

  @ApiProperty({
    description: 'What kind of commercial document this is',
    enum: COMMERCIAL_DOCUMENT_TYPES,
    example: 'COMMERCIAL_PROPOSAL',
  })
  @IsIn(COMMERCIAL_DOCUMENT_TYPES, {
    message: 'documentType is not a document this system can produce',
  })
  documentType!: CommercialDocumentType;

  @ApiProperty({
    description: 'Who the document is addressed to',
    maxLength: COMMERCIAL_LIMITS.maxCustomerName,
  })
  @Transform(trim)
  @IsString()
  @MaxLength(COMMERCIAL_LIMITS.maxCustomerName)
  customerName!: string;
}

/**
 * `PATCH admin/commercial-documents/:id` — the fields a DRAFT may change, and no others (§5).
 *
 * IT IS WRITTEN OUT RATHER THAN DERIVED FROM THE CREATE DTO, and the difference is the point: `estimateId`
 * and `documentType` are NOT optional here, they are ABSENT. An edit that could re-point a draft at another
 * snapshot or rename its type would be a re-issue wearing an edit's clothes, and the create DTO's shape is
 * exactly where those two fields live.
 */
export class UpdateCommercialDocumentDraftDto {
  @ApiPropertyOptional({ maxLength: COMMERCIAL_LIMITS.maxCustomerName })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(COMMERCIAL_LIMITS.maxCustomerName)
  customerName?: string;

  @ApiPropertyOptional({ maxLength: COMMERCIAL_LIMITS.maxCustomerCompany })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(COMMERCIAL_LIMITS.maxCustomerCompany)
  customerCompany?: string;

  @ApiPropertyOptional({ maxLength: COMMERCIAL_LIMITS.maxCustomerEmail })
  @Transform(trim)
  @IsOptional()
  @IsEmail({}, { message: 'customerEmail must be an e-mail address' })
  @MaxLength(COMMERCIAL_LIMITS.maxCustomerEmail)
  customerEmail?: string;

  @ApiPropertyOptional({ maxLength: COMMERCIAL_LIMITS.maxCustomerPhone })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(COMMERCIAL_LIMITS.maxCustomerPhone)
  customerPhone?: string;

  @ApiPropertyOptional({ maxLength: COMMERCIAL_LIMITS.maxCustomerAddress })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(COMMERCIAL_LIMITS.maxCustomerAddress)
  customerAddress?: string;

  @ApiPropertyOptional({ maxLength: COMMERCIAL_LIMITS.maxCustomerReference })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(COMMERCIAL_LIMITS.maxCustomerReference)
  customerReference?: string;

  @ApiPropertyOptional({ maxLength: COMMERCIAL_LIMITS.maxNotes })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(COMMERCIAL_LIMITS.maxNotes)
  notes?: string;

  @ApiPropertyOptional({ example: '2026-12-31' })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @Matches(ISO_DATE, { message: 'validUntil must be an ISO date (YYYY-MM-DD)' })
  validUntil?: string;
}

/**
 * `POST admin/commercial-documents/:id/transitions` — one lifecycle step.
 *
 * `ISSUED` IS NOT IN THE ENUM, and its absence is the contract: issuing renders and stores an artifact, so it
 * has its own route. A caller who sends `ISSUED` here gets a 400 from the pipe rather than a document whose
 * number exists without a PDF.
 */
export class TransitionCommercialDocumentDto {
  @ApiProperty({
    description: 'The state this step moves the document to',
    enum: COMMERCIAL_DOCUMENT_STATUSES.filter((status) => status !== 'ISSUED'),
  })
  @IsIn(
    COMMERCIAL_DOCUMENT_STATUSES.filter((status) => status !== 'ISSUED'),
    { message: 'to is not a lifecycle step this route performs' },
  )
  to!: Exclude<CommercialDocumentStatus, 'ISSUED'>;

  @ApiPropertyOptional({
    description: 'Why this step was taken; recorded on the event, never on the document',
    maxLength: COMMERCIAL_LIMITS.maxNotes,
  })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(COMMERCIAL_LIMITS.maxNotes)
  note?: string;
}

/**
 * `POST admin/commercial-documents/:id/replacements` — a NEW version of an issued document (§5).
 *
 * `estimateId` IS OPTIONAL AND MEANS SOMETHING: omitted, the new version copies the same snapshot and is a
 * revision of the same terms; supplied, the version is priced from a NEWER snapshot, which is how a price
 * change reaches an offer that already went out.
 */
export class ReplaceCommercialDocumentDto extends UpdateCommercialDocumentDraftDto {
  @ApiPropertyOptional({
    description: 'Price the new version from this snapshot instead of the superseded document’s',
    maxLength: ID_MAX,
  })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(ID_MAX)
  estimateId?: string;
}

/** `GET admin/commercial-documents` — the operator's page of documents. */
export class ListCommercialDocumentsQueryDto {
  @ApiPropertyOptional({ enum: COMMERCIAL_DOCUMENT_STATUSES })
  @IsOptional()
  @IsIn(COMMERCIAL_DOCUMENT_STATUSES, { message: 'status is not a status this system defines' })
  status?: CommercialDocumentStatus;

  @ApiPropertyOptional({ enum: COMMERCIAL_DOCUMENT_TYPES })
  @IsOptional()
  @IsIn(COMMERCIAL_DOCUMENT_TYPES, { message: 'documentType is not a document this system produces' })
  documentType?: CommercialDocumentType;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 25 })
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

