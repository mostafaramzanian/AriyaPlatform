import { Module } from '@nestjs/common';
import { UsersService } from './users.service';
import { DirectoryService } from './directory.service';
import { UsersController } from './users.controller';
import { PrismaModule } from '../database/prisma.module';
import { RbacModule } from '../auth/rbac/rbac.module';
import { PrincipalRevocationModule } from '../auth/principal-revocation.module';
import { StorageModule } from '../storage/storage.module';
import { ConnectionRegistryModule } from '../messaging/connection-registry.module';

@Module({
  imports: [
    PrismaModule,
    RbacModule,
    StorageModule,
    PrincipalRevocationModule,
    ConnectionRegistryModule,
  ],
  providers: [UsersService, DirectoryService],
  controllers: [UsersController],
  exports: [UsersService, DirectoryService],
})
export class UsersModule {}
