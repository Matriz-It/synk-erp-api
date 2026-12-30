import { Module } from '@nestjs/common';
import { envFiles } from './config/env-files';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerModule } from '@nestjs/throttler';
import { ScheduleModule } from '@nestjs/schedule';

import appConfig from './config/app.config';
import databaseConfig from './config/database.config';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AdminModule } from './modules/admin/admin.module';
import { PlansModule } from './modules/plans/plans.module';
import { AuthModule } from './modules/auth/auth.module';
import { BillsModule } from './modules/bills/bills.module';
import { CashflowModule } from './modules/cashflow/cashflow.module';
import { EmployeesModule } from './modules/employees/employees.module';
import { FaturasModule } from './modules/faturas/faturas.module';
import { PurchaseOrdersModule } from './modules/purchase-orders/purchase-orders.module';
import { ClientsModule } from './modules/clients/clients.module';
import { ReceivablesModule } from './modules/receivables/receivables.module';
import { OrdersModule } from './modules/orders/orders.module';
import { NfeModule } from './modules/nfe/nfe.module';
import { QuotesModule } from './modules/quotes/quotes.module';
import { ProductsModule } from './modules/products/products.module';
import { ServicesModule } from './modules/services/services.module';
import { TenantsModule } from './modules/tenants/tenants.module';
import { TenantConfigModule } from './modules/tenant-config/tenant-config.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { FiscalModule } from './modules/fiscal/fiscal.module';
import { SuppliersModule } from './modules/suppliers/suppliers.module';
import { UsersModule } from './modules/users/users.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [appConfig, databaseConfig],
      envFilePath: envFiles(),
    }),

    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => config.get('database') as object,
    }),

    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: () => ({
        throttlers: [
          { name: 'short', ttl: 1000, limit: 10 },
          { name: 'medium', ttl: 10000, limit: 50 },
          { name: 'long', ttl: 60000, limit: 200 },
        ],
      }),
    }),

    ScheduleModule.forRoot(),
    AuthModule,
    AdminModule,
    PlansModule,
    FaturasModule,
    TenantsModule,
    TenantConfigModule,
    IntegrationsModule,
    FiscalModule,
    UsersModule,
    EmployeesModule,
    ProductsModule,
    ServicesModule,
    ClientsModule,
    OrdersModule,
    QuotesModule,
    BillsModule,
    ReceivablesModule,
    SuppliersModule,
    NfeModule,
    CashflowModule,
    PurchaseOrdersModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
