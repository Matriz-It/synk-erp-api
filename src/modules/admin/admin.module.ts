import { AdminDeletionService } from './admin-deletion.service';
import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Fatura } from '../faturas/entities/fatura.entity';
import { FaturasModule } from '../faturas/faturas.module';
import { Plan } from '../plans/entities/plan.entity';
import { PlansModule } from '../plans/plans.module';
import { Tenant } from '../tenants/entities/tenant.entity';
import { UserTenant } from '../tenants/entities/user-tenant.entity';
import { User } from '../users/entities/user.entity';
import { AdminAuthController, AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { PlatformAdminGuard } from './guards/platform-admin.guard';

@Module({
  imports: [
    TypeOrmModule.forFeature([Tenant, User, Fatura, UserTenant, Plan]),
    JwtModule.register({}),
    FaturasModule,
    PlansModule,
  ],
  controllers: [AdminAuthController, AdminController],
  providers: [AdminService, AdminDeletionService, PlatformAdminGuard],
})
export class AdminModule {}
