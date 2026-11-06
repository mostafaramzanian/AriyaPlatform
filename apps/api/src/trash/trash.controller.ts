import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import type { Request as ExRequest } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { TrashService } from './trash.service';

/**
 * Phase 4 — centralized Recycle Bin. Identity comes ONLY from the bearer
 * principal; entity types/ids in the path are re-verified against the stored
 * trash row, never trusted as authorization facts.
 */
@Controller('trash')
@UseGuards(JwtAuthGuard)
export class TrashController {
  constructor(private readonly trash: TrashService) {}

  private subject(req: ExRequest): string {
    return (req as unknown as { user: { sub: string } }).user.sub;
  }

  @Get()
  async list(
    @Request() req: ExRequest,
    @Query('entityType') entityType?: string,
    @Query('search') search?: string,
    @Query('cursor') cursor?: string
  ) {
    return this.trash.list(this.subject(req), { entityType, search, cursor });
  }

  @Get(':id')
  async preview(@Request() req: ExRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.trash.preview(this.subject(req), id);
  }

  @Post(':id/restore')
  @HttpCode(200)
  async restore(@Request() req: ExRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.trash.restore(this.subject(req), id);
  }
}
