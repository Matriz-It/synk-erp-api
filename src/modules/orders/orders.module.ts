import { PlansModule } from '../plans/plans.module';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Client } from '../clients/entities/client.entity';
import { ProductMovement } from '../products/entities/product-movement.entity';
import { Product } from '../products/entities/product.entity';
import { Receivable } from '../receivables/entities/receivable.entity';
import { Service } from '../services/entities/service.entity';
import { UsersModule } from '../users/users.module';
import { OrderItem } from './entities/order-item.entity';
import { Order } from './entities/order.entity';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Order,
      OrderItem,
      Product,
      Client,
      Receivable,
      ProductMovement,
      Service,
    ]),
    PlansModule,
    UsersModule,
  ],
  controllers: [OrdersController],
  providers: [OrdersService, RolesGuard],
  exports: [OrdersService],
})
export class OrdersModule {}
