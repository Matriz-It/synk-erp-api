import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { SkipBillingGate } from '../../common/decorators/skip-billing-gate.decorator';
import { MarcarPagoDto } from '../faturas/dto/marcar-pago.dto';
import { CreatePlanDto, UpdatePlanDto } from '../plans/dto/plan.dto';
import { UpdateTenantBillingDto } from '../plans/dto/tenant-billing.dto';
import { AdminDeletionService } from './admin-deletion.service';
import { AdminService } from './admin.service';
import { AdminDeleteTenantDto } from './dto/admin-delete-tenant.dto';
import {
  AdminFaturasQueryDto,
  AdminTenantsQueryDto,
  AdminUsersQueryDto,
} from './dto/admin-list-query.dto';
import { AdminLoginDto } from './dto/admin-login.dto';
import { PlatformAdminGuard } from './guards/platform-admin.guard';

/** Login do painel do dono da plataforma. Credenciais vêm do .env (ADMIN_*). */
@Controller('admin/auth')
@SkipBillingGate()
@UseGuards(ThrottlerGuard)
export class AdminAuthController {
  constructor(private readonly service: AdminService) {}

  // Poucas tentativas: 5 por minuto e 20 a cada 15 minutos por IP.
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle({
    medium: { limit: 5, ttl: 60_000 },
    long: { limit: 20, ttl: 15 * 60_000 },
  })
  login(@Body() dto: AdminLoginDto) {
    return this.service.login(dto);
  }
}

@Controller('admin')
@SkipBillingGate()
@UseGuards(PlatformAdminGuard)
export class AdminController {
  constructor(
    private readonly service: AdminService,
    private readonly deletion: AdminDeletionService,
  ) {}

  @Get('overview')
  overview() {
    return this.service.overview();
  }

  @Get('tenants')
  tenants(@Query() query: AdminTenantsQueryDto) {
    return this.service.listTenants(query);
  }

  @Get('tenants/:id')
  tenant(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.service.getTenant(id);
  }

  @Patch('tenants/:id/billing')
  updateTenantBilling(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateTenantBillingDto,
  ) {
    return this.service.updateTenantBilling(id, dto);
  }

  /** Exclusão definitiva da empresa (e das incluídas no plano dela). */
  @Delete('tenants/:id')
  deleteTenant(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AdminDeleteTenantDto,
  ) {
    return this.deletion.deleteTenant(id, dto.confirmName);
  }

  @Delete('users/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteUser(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.deletion.deleteUser(id);
  }

  @Get('plans')
  plans() {
    return this.service.listPlans();
  }

  @Post('plans')
  createPlan(@Body() dto: CreatePlanDto) {
    return this.service.createPlan(dto);
  }

  @Patch('plans/:code')
  updatePlan(@Param('code') code: string, @Body() dto: UpdatePlanDto) {
    return this.service.updatePlan(code, dto);
  }

  @Get('users')
  users(@Query() query: AdminUsersQueryDto) {
    return this.service.listUsers(query);
  }

  @Get('faturas')
  faturas(@Query() query: AdminFaturasQueryDto) {
    return this.service.listFaturas(query);
  }

  @Post('faturas/:id/marcar-pago')
  @HttpCode(HttpStatus.OK)
  marcarPago(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: MarcarPagoDto,
  ) {
    return this.service.marcarPago(id, dto);
  }
}
