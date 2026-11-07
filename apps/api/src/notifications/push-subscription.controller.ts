import { Body, Controller, Delete, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { IsString, MaxLength, IsOptional } from 'class-validator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PushSubscriptionService } from './push-subscription.service';
import type { Request as ExRequest } from 'express';
import { Request } from '@nestjs/common';

class PushSubscribeDto {
  @IsString() @MaxLength(2048) endpoint!: string;
  @IsString() @MaxLength(512) p256dh!: string;
  @IsString() @MaxLength(256) auth!: string;
  @IsOptional() @IsString() @MaxLength(512) userAgent?: string;
}

/**
 * WEB PUSH subscriptions — ownership is the JWT subject, never a wire field:
 * there is no `userId` in the DTO, so no request can claim another user's
 * device. The endpoint field is the browser-issued push URL; p256dh/auth are
 * stored, never returned to anyone else and never logged.
 */
@UseGuards(JwtAuthGuard)
@Controller('notifications/push-subscriptions')
export class PushSubscriptionController {
  constructor(private readonly service: PushSubscriptionService) {}

  private subject(req: ExRequest): string {
    return (req as unknown as { user?: { sub?: string } }).user?.sub as string;
  }

  @Get()
  list(@Request() req: ExRequest) {
    return this.service.list(this.subject(req));
  }

  @Post()
  @HttpCode(201)
  subscribe(@Request() req: ExRequest, @Body() dto: PushSubscribeDto) {
    return this.service.subscribe(this.subject(req), dto);
  }

  @Delete(':id')
  @HttpCode(200)
  unsubscribe(@Request() req: ExRequest, @Param('id') id: string) {
    return this.service.unsubscribe(this.subject(req), id);
  }

  /** VAPID public key the client needs to build the PushSubscription — the
   *  PUBLIC half only; the private key never leaves the process env. */
  @Get('public-key')
  publicKey(@Request() req: ExRequest) {
    void req;
    return { key: this.service.vapidPublicKey() };
  }
}
