import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { Permissions } from '../auth/rbac/constants/permissions';
import { RequestContextService } from '../common/request-context.service';
import {
  CommercialDocumentService,
  type CommercialDocumentActor,
  type CommercialDocumentDraftPatch,
  type CommercialDocumentResponse,
} from './commercial-document.service';
import { toHttpException } from './commercial-document.errors';
import {
  CreateCommercialDocumentDto,
  ListCommercialDocumentsQueryDto,
  ReplaceCommercialDocumentDto,
  TransitionCommercialDocumentDto,
  UpdateCommercialDocumentDraftDto,
} from './dto/commercial-document.dto';

/**
 * PHASE 8.4 §11: the INTERNAL commercial-document surface — `admin/commercial-documents`.
 *
 * IT REUSES `admin.system.read` / `admin.system.settings` INSTEAD OF INVENTING PERMISSION CODES. A price
 * list and a commercial document are both platform commercial configuration, both codes already exist and
 * are already granted to the administrative roles, and PHASE 8.2's report §13 recorded the same trade for
 * the same reason: a NEW permission domain means a Core enum value, a migration that cannot share a
 * transaction with the seed that uses it, and a re-seed of the permission matrix. The right long-term home
 * is a `sales.*` domain (a proposal is a sales operation, not platform administration), and this phase's
 * report records that as an outstanding BUSINESS decision rather than a technical gap.
 *
 * `platformAdmin: true` IS NOT A SHORTCUT. Every caller here holds an administrative permission, and this is
 * the ORGANISATION's own commercial record: the tenant in scope comes from the authenticated context
 * (`RequestContextService`), never from a body, so the service still refuses another tenant's document. The
 * customer-facing, tenant-scoped surface belongs to the next phase, not this one.
 *
 * EVERY REFUSAL IS CONVERTED IN ONE PLACE. `toHttpException` is the single mapping from a domain code to a
 * status (§11), so these routes cannot disagree about what `DOCUMENT_NOT_EDITABLE` means, and a non-domain
 * error passes through untouched instead of being dressed up as a document refusal.
 */
@ApiTags('Admin Commercial Documents')
@ApiBearerAuth()
@Controller('admin/commercial-documents')
@UseGuards(JwtAuthGuard)
export class AdminCommercialDocumentsController {
  constructor(private readonly documents: CommercialDocumentService) {}

  /** `GET admin/commercial-documents` — the operator's page, newest first, scoped to the caller. */
  @Get()
  @Roles(Permissions.ADMIN_SYSTEM_READ)
  @ApiOperation({ summary: 'List commercial documents (statuses are evaluated at read time)' })
  async list(@Query() query: ListCommercialDocumentsQueryDto) {
    return this.http(() => this.documents.list(query, this.actor()));
  }

  /**
   * `POST admin/commercial-documents` — draft a document from a pricing snapshot.
   *
   * THE BODY NAMES A SNAPSHOT, NOT A PRICE. Everything printed on the document is copied from that estimate
   * row inside this call, so a caller cannot influence an amount through any field it can send.
   */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles(Permissions.ADMIN_SYSTEM_SETTINGS)
  @ApiOperation({ summary: 'Create a DRAFT commercial document from a pricing snapshot' })
  async create(@Body() dto: CreateCommercialDocumentDto): Promise<CommercialDocumentResponse> {
    return this.http(() =>
      this.documents.createFromSnapshot(
        dto.estimateId,
        {
          documentType: dto.documentType,
          customerName: dto.customerName,
          customerCompany: dto.customerCompany ?? null,
          customerEmail: dto.customerEmail ?? null,
          customerPhone: dto.customerPhone ?? null,
          customerAddress: dto.customerAddress ?? null,
          customerReference: dto.customerReference ?? null,
          notes: dto.notes ?? null,
          ...(dto.validUntil !== undefined ? { validUntil: dto.validUntil } : {}),
        },
        this.actor(),
      ),
    );
  }

  /** `GET admin/commercial-documents/:id` — one document with its history and its artifact link. */
  @Get(':id')
  @Roles(Permissions.ADMIN_SYSTEM_READ)
  @ApiOperation({ summary: 'Read one commercial document with its lifecycle log' })
  async get(@Param('id') id: string): Promise<CommercialDocumentResponse> {
    return this.http(() => this.documents.get(id, this.actor()));
  }

  /**
   * `GET admin/commercial-documents/:id/preview` — the SAME template the PDF is built from, as HTML.
   *
   * It is available for a draft, because nothing is stored and nothing is issued: this is what the document
   * currently says, rendered by the one function that also renders the artifact.
   */
  @Get(':id/preview')
  @Roles(Permissions.ADMIN_SYSTEM_READ)
  @ApiOperation({ summary: 'Render the document as printable HTML (no artifact is produced)' })
  async preview(@Param('id') id: string): Promise<{ html: string; footerHtml: string }> {
    return this.http(() => this.documents.previewHtml(id, this.actor()));
  }

  /** `PATCH admin/commercial-documents/:id` — edit a DRAFT: customer details, notes, validity. */
  @Patch(':id')
  @Roles(Permissions.ADMIN_SYSTEM_SETTINGS)
  @ApiOperation({ summary: 'Edit a DRAFT document (nothing else is editable)' })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateCommercialDocumentDraftDto,
  ): Promise<CommercialDocumentResponse> {
    return this.http(() => this.documents.updateDraft(id, this.patch(dto), this.actor()));
  }

  /** `POST admin/commercial-documents/:id/transitions` — submit, approve, return, cancel, accept, reject. */
  @Post(':id/transitions')
  @HttpCode(HttpStatus.OK)
  @Roles(Permissions.ADMIN_SYSTEM_SETTINGS)
  @ApiOperation({ summary: 'Advance the document along a permitted lifecycle edge' })
  async transition(
    @Param('id') id: string,
    @Body() dto: TransitionCommercialDocumentDto,
  ): Promise<CommercialDocumentResponse> {
    return this.http(() => this.documents.transition(id, dto.to, this.actor(), dto.note ?? null));
  }

  /**
   * `POST admin/commercial-documents/:id/issue` — number, artifact and state in one commit.
   *
   * An empty body ON PURPOSE: there is nothing to choose. The number comes from the sequence, the amounts
   * from the frozen row and the artifact from the template — a field here would be a way to influence a
   * document that is about to become immutable.
   */
  @Post(':id/issue')
  @HttpCode(HttpStatus.OK)
  @Roles(Permissions.ADMIN_SYSTEM_SETTINGS)
  @ApiOperation({ summary: 'Issue the document: allocate its number and store its rendered artifact' })
  async issue(@Param('id') id: string): Promise<CommercialDocumentResponse> {
    return this.http(() => this.documents.issue(id, this.actor()));
  }

  /** `POST admin/commercial-documents/:id/replacements` — a NEW version; the old row stays frozen. */
  @Post(':id/replacements')
  @HttpCode(HttpStatus.CREATED)
  @Roles(Permissions.ADMIN_SYSTEM_SETTINGS)
  @ApiOperation({ summary: 'Supersede an issued document with a new DRAFT version' })
  async replace(
    @Param('id') id: string,
    @Body() dto: ReplaceCommercialDocumentDto,
  ): Promise<CommercialDocumentResponse> {
    return this.http(() =>
      this.documents.replace(
        id,
        this.patch(dto),
        this.actor(),
        dto.estimateId !== undefined ? { estimateId: dto.estimateId } : {},
      ),
    );
  }

  /** `GET admin/commercial-documents/:id/download` — a short-lived signed URL for the stored PDF. */
  @Get(':id/download')
  @Roles(Permissions.ADMIN_SYSTEM_READ)
  @ApiOperation({ summary: 'Signed, short-lived URL for the issued artifact' })
  async download(
    @Param('id') id: string,
  ): Promise<{ url: string; expiresInSeconds: number; fileName: string }> {
    return this.http(() => this.documents.downloadUrl(id, this.actor()));
  }

  // -----------------------------------------------------------------------------------------------
  // The three translations every route above performs
  // -----------------------------------------------------------------------------------------------

  /** WHO is acting: the authenticated context, never the body. */
  protected actor(): CommercialDocumentActor {
    const context = RequestContextService.get();
    return {
      tenantId: context?.tenantId ?? null,
      // Every caller of this controller holds an administrative permission — see the class comment.
      platformAdmin: true,
      actorId: context?.userId ?? null,
      actorType: 'STAFF',
    };
  }

  /** FIELD BY FIELD, never a spread of the body: a field nobody declared cannot reach the service. */
  protected patch(dto: UpdateCommercialDocumentDraftDto): CommercialDocumentDraftPatch {
    return {
      ...(dto.customerName !== undefined ? { customerName: dto.customerName } : {}),
      ...(dto.customerCompany !== undefined ? { customerCompany: dto.customerCompany } : {}),
      ...(dto.customerEmail !== undefined ? { customerEmail: dto.customerEmail } : {}),
      ...(dto.customerPhone !== undefined ? { customerPhone: dto.customerPhone } : {}),
      ...(dto.customerAddress !== undefined ? { customerAddress: dto.customerAddress } : {}),
      ...(dto.customerReference !== undefined ? { customerReference: dto.customerReference } : {}),
      ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
      ...(dto.validUntil !== undefined ? { validUntil: dto.validUntil } : {}),
    };
  }

  /** The domain's refusal, as HTTP — the ONLY place a code becomes a status. */
  protected async http<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw toHttpException(error);
    }
  }
}

