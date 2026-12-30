import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RolesGuard } from '../../common/guards/roles.guard';
import { MarketplaceIntegration } from '../integrations/entities/marketplace-integration.entity';
import { PlansModule } from '../plans/plans.module';
import { FiscalAccount } from './entities/fiscal-account.entity';
import { FiscalSettings } from './entities/fiscal-settings.entity';
import { FiscalStoreLink } from './entities/fiscal-store-link.entity';
import { TaxClass } from './entities/tax-class.entity';
import { FiscalController } from './fiscal.controller';
import { FiscalService } from './fiscal.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      FiscalAccount,
      FiscalStoreLink,
      TaxClass,
      FiscalSettings,
      MarketplaceIntegration,
    ]),
    PlansModule,
  ],
  controllers: [FiscalController],
  providers: [FiscalService, RolesGuard],
  exports: [FiscalService],
})
export class FiscalModule {}
