import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RolesGuard } from '../../common/guards/roles.guard';
import { User } from '../users/entities/user.entity';
import { MarketplaceIntegration } from './entities/marketplace-integration.entity';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';

@Module({
  imports: [TypeOrmModule.forFeature([MarketplaceIntegration, User])],
  controllers: [IntegrationsController],
  providers: [IntegrationsService, RolesGuard],
  exports: [IntegrationsService],
})
export class IntegrationsModule {}
