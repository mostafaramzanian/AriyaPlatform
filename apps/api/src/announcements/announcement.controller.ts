import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Request, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AnnouncementAttachmentService } from './announcement-attachment.service';
import type { AuthenticatedPrincipalRequest } from '../auth/auth.types';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { Permissions } from '../auth/rbac/constants/permissions';
import { AnnouncementService } from './announcement.service';
import { AnnouncementQueryDto, EditAnnouncementDto, ReadReportQueryDto, TransitionAnnouncementDto, WriteAnnouncementDto } from './announcement.dto';

@Controller('announcements')
@UseGuards(JwtAuthGuard)
export class AnnouncementController {
  constructor(private readonly announcements: AnnouncementService, private readonly attachments: AnnouncementAttachmentService) {}

  @Get()
  list(@Request() req: AuthenticatedPrincipalRequest, @Query() query: AnnouncementQueryDto) {
    return this.announcements.list(req.user.sub, query);
  }

  @Get('management')
  @Roles(Permissions.ANNOUNCEMENTS_MANAGE)
  management(@Request() req: AuthenticatedPrincipalRequest, @Query() query: AnnouncementQueryDto) {
    return this.announcements.list(req.user.sub, query, true);
  }

  /**
   * Literal path — declared BEFORE every `:id` route, so Nest can never read this segment as
   * an announcement id (the route-order trap documented on UsersController in 49D-1).
   *
   * Caller-scoped like the list it aggregates: the contract has no recipient, tenant or
   * status parameter, and the count comes from the authenticated subject alone.
   */
  @Get('unread-count')
  unreadCount(@Request() req: AuthenticatedPrincipalRequest) {
    return this.announcements.unreadCount(req.user.sub);
  }

  @Post()
  @Roles(Permissions.ANNOUNCEMENTS_MANAGE)
  create(@Request() req: AuthenticatedPrincipalRequest, @Body() dto: WriteAnnouncementDto) {
    return this.announcements.create(req.user.sub, dto);
  }

  @Patch(':id')
  @Roles(Permissions.ANNOUNCEMENTS_MANAGE)
  edit(@Request() req: AuthenticatedPrincipalRequest, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() dto: EditAnnouncementDto) {
    return this.announcements.edit(req.user.sub, id, dto);
  }

  @Post(':id/attachments')
  @UseInterceptors(FileInterceptor('file'))
  upload(
    @Request() req: AuthenticatedPrincipalRequest,
    @Param('id') id: string,
    @UploadedFile() file: { originalname: string; mimetype: string; size: number; buffer: Buffer },
  ) {
    return this.attachments.upload(req.user.sub, id, file);
  }

  @Delete('attachments/:attachmentId')
  @Roles(Permissions.ANNOUNCEMENTS_MANAGE)
  removeAttachment(@Request() req: AuthenticatedPrincipalRequest, @Param('attachmentId') attachmentId: string) {
    return this.attachments.remove(req.user.sub, attachmentId);
  }

  @Get('attachments/:attachmentId/url')
  downloadUrl(@Request() req: AuthenticatedPrincipalRequest, @Param('attachmentId') attachmentId: string) {
    return this.attachments.downloadUrl(req.user.sub, attachmentId);
  }

  @Get(':id/read-report')
  @Roles(Permissions.ANNOUNCEMENTS_MANAGE)
  readReport(@Request() req: AuthenticatedPrincipalRequest, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Query() query: ReadReportQueryDto) {
    return this.announcements.readReport(req.user.sub, id, query);
  }

  @Post(':id/read')
  markRead(@Request() req: AuthenticatedPrincipalRequest, @Param('id') id: string) {
    return this.announcements.markRead(req.user.sub, id);
  }

  @Patch(':id/status')
  @Roles(Permissions.ANNOUNCEMENTS_MANAGE)
  transition(@Request() req: AuthenticatedPrincipalRequest, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() dto: TransitionAnnouncementDto) {
    return this.announcements.transition(req.user.sub, id, dto);
  }
}
