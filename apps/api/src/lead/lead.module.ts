import { Module } from '@nestjs/common';
import { LeadService } from './lead.service';
import { PublicLeadController } from './public-lead.controller';
import { PrismaModule } from '../database/prisma.module';

/**
 * PHASE 8.1: the module now has a controller.
 *
 * Before this phase `LeadService` was a provider nothing could reach: no controller existed
 * and no composition root imported the module, so the capability's only users were its own
 * unit tests. `PublicLeadController` is the HTTP surface; the internal lead-management
 * routes (list/assign/status) still belong to the sales workflow and are Phase 8.5's work,
 * so they are deliberately absent here rather than half-built.
 */
@Module({
  imports: [PrismaModule],
  controllers: [PublicLeadController],
  providers: [LeadService],
  exports: [LeadService],
})
export class LeadModule {}
