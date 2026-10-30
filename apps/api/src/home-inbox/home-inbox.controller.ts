import { Controller, Get, Query, Request, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedPrincipalRequest } from '../auth/auth.types';
import { HomeInboxService } from './home-inbox.service';
import { HomeInboxQueryDto } from './home-inbox.dto';

@Controller('home/inbox')
@UseGuards(JwtAuthGuard)
export class HomeInboxController {
  constructor(private readonly inbox: HomeInboxService) {}

  @Get()
  list(@Request() request: AuthenticatedPrincipalRequest, @Query() query: HomeInboxQueryDto) {
    return this.inbox.list(request.user.sub, query);
  }
}
