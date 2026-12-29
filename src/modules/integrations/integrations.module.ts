import { PlansModule } from '../plans/plans.module';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RolesGuard } from '../../common/guards/roles.guard';
import { User } from '../users/entities/user.entity';
import { MarketplaceIntegration } from './entities/marketplace-integration.entity';
import { MarketplaceNotification } from './entities/marketplace-notification.entity';
import { MercadoLivreController } from './mercado-livre/mercado-livre.controller';
import { MlAuthService } from './mercado-livre/ml-auth.service';
import { MlClientService } from './mercado-livre/ml-client.service';
import { MlNotificationsService } from './mercado-livre/ml-notifications.service';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      MarketplaceIntegration,
      MarketplaceNotification,
      User,
    ]),
    PlansModule,
  ],
  // MercadoLivreController antes: suas rotas fixas não podem cair em `:id`
  controllers: [MercadoLivreController, IntegrationsController],
  providers: [
    IntegrationsService,
    MlAuthService,
    MlClientService,
    MlNotificationsService,
    RolesGuard,
  ],
  exports: [IntegrationsService, MlClientService],
})
export class IntegrationsModule {}
