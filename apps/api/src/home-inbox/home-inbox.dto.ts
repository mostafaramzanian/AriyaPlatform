import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import type { InboxCategory, InboxSourceId } from '../platform/home-inbox/inbox-source.contract';

export class HomeInboxQueryDto {
  @IsOptional()
  @IsIn(['CORRESPONDENCE', 'MESSAGE', 'NOTIFICATION', 'COMMERCE_APPROVAL', 'HR_LEAVE', 'HR_MISSION', 'FINANCIAL_CHECK'])
  source?: InboxSourceId;

  @IsOptional()
  @IsIn(['ACTION', 'COMMUNICATION', 'NOTIFICATION'])
  category?: InboxCategory;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  cursor?: string;
}
