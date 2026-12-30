import { PlansModule } from '../plans/plans.module';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RolesGuard } from '../../common/guards/roles.guard';
import { User } from '../users/entities/user.entity';
import { MarketplaceIntegration } from './entities/marketplace-integration.entity';
import { MarketplaceLink } from './entities/marketplace-link.entity';
import { MarketplaceNotification } from './entities/marketplace-notification.entity';
import { LojaPropriaSyncService } from './loja-propria/loja-propria-sync.service';
import { OrdersModule } from '../orders/orders.module';
import { MercadoLivreController } from './mercado-livre/mercado-livre.controller';
import { MlAuthService } from './mercado-livre/ml-auth.service';
import { MlClientService } from './mercado-livre/ml-client.service';
import { MlNotificationsService } from './mercado-livre/ml-notifications.service';
import { MlSyncService } from './mercado-livre/ml-sync.service';
import { ChannelOrdersController } from './channel-orders/channel-orders.controller';
import { ChannelOrdersService } from './channel-orders/channel-orders.service';
import { Order } from '../orders/entities/order.entity';
import { LojaPropriaController } from './loja-propria/loja-propria.controller';
import { LojaPropriaService } from './loja-propria/loja-propria.service';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      MarketplaceIntegration,
      MarketplaceNotification,
      MarketplaceLink,
      Order,
      User,
    ]),
    PlansModule,
    OrdersModule,
  ],
  // Controllers de loja antes: suas rotas fixas não podem cair em `:id`
  controllers: [
    MercadoLivreController,
    LojaPropriaController,
    ChannelOrdersController,
    IntegrationsController,
  ],
  providers: [
    IntegrationsService,
    MlAuthService,
    MlClientService,
    MlNotificationsService,
    LojaPropriaService,
    LojaPropriaSyncService,
    MlSyncService,
    ChannelOrdersService,
    RolesGuard,
  ],
  exports: [IntegrationsService, MlClientService],
})
export class IntegrationsModule {}
