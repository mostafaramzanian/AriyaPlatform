import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { PrismaModule } from '../database/prisma.module';
import { LoginSurfaceController } from './login-surface.controller';
import { LoginSurfaceService } from './login-surface.service';

/**
 * The public sign-in surface's module.
 *
 * It imports `PrismaModule` (the service pings the CORE database, because that is the dependency
 * the sign-in path itself needs) and NOTHING from the business domains: this payload describes
 * the platform's own sign-in door, so it must be mountable in every runtime that serves one —
 * the combined composition root and the Core-only one — without dragging a bounded context in.
 */
@Module({
  imports: [ConfigModule, PrismaModule],
  controllers: [LoginSurfaceController],
  providers: [LoginSurfaceService],
  exports: [LoginSurfaceService],
})
export class LoginSurfaceModule {}
