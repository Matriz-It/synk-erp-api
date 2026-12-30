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
  Put,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { UserRole } from '../../core/enums/enums';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import {
  CertificateDto,
  CreateFiscalAccountDto,
  UpdateFiscalAccountDto,
} from './dto/fiscal-account.dto';
import { FiscalSettingsDto } from './dto/fiscal-settings.dto';
import { SetStoresDto } from './dto/stores.dto';
import { CreateTaxClassDto, UpdateTaxClassDto } from './dto/tax-class.dto';
import { FiscalService } from './fiscal.service';

const IdParam = () => Param('id', new ParseUUIDPipe());

/** Configurações fiscais do grupo de empresas */
@Controller('fiscal')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.PROPRIETARIO, UserRole.ADMIN)
export class FiscalController {
  constructor(private readonly service: FiscalService) {}

  // Contas da nota fiscal
  @Get('accounts')
  list(@CurrentUser() u: AuthUser) {
    return this.service.listAccounts(u.tenantId);
  }

  @Post('accounts')
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateFiscalAccountDto) {
    return this.service.createAccount(u.tenantId, dto);
  }

  @Get('accounts/:id')
  get(@CurrentUser() u: AuthUser, @IdParam() id: string) {
    return this.service.getAccount(u.tenantId, id);
  }

  @Patch('accounts/:id')
  update(
    @CurrentUser() u: AuthUser,
    @IdParam() id: string,
    @Body() dto: UpdateFiscalAccountDto,
  ) {
    return this.service.updateAccount(u.tenantId, id, dto);
  }

  @Delete('accounts/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentUser() u: AuthUser, @IdParam() id: string) {
    return this.service.removeAccount(u.tenantId, id);
  }

  @Put('accounts/:id/certificate')
  certificate(
    @CurrentUser() u: AuthUser,
    @IdParam() id: string,
    @Body() dto: CertificateDto,
  ) {
    return this.service.setCertificate(u.tenantId, id, dto);
  }

  @Delete('accounts/:id/certificate')
  removeCertificate(@CurrentUser() u: AuthUser, @IdParam() id: string) {
    return this.service.removeCertificate(u.tenantId, id);
  }

  @Put('accounts/:id/stores')
  setStores(
    @CurrentUser() u: AuthUser,
    @IdParam() id: string,
    @Body() dto: SetStoresDto,
  ) {
    return this.service.setStores(u.tenantId, id, dto.stores);
  }

  // Lojas do grupo
  @Get('stores')
  stores(@CurrentUser() u: AuthUser) {
    return this.service.listStores(u.tenantId);
  }

  // Classes de impostos
  @Get('tax-classes')
  taxClasses(@CurrentUser() u: AuthUser) {
    return this.service.listTaxClasses(u.tenantId);
  }

  @Post('tax-classes')
  createTaxClass(@CurrentUser() u: AuthUser, @Body() dto: CreateTaxClassDto) {
    return this.service.createTaxClass(u.tenantId, dto);
  }

  @Patch('tax-classes/:id')
  updateTaxClass(
    @CurrentUser() u: AuthUser,
    @IdParam() id: string,
    @Body() dto: UpdateTaxClassDto,
  ) {
    return this.service.updateTaxClass(u.tenantId, id, dto);
  }

  @Delete('tax-classes/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  removeTaxClass(@CurrentUser() u: AuthUser, @IdParam() id: string) {
    return this.service.removeTaxClass(u.tenantId, id);
  }

  // Configuração geral
  @Get('settings')
  settings(@CurrentUser() u: AuthUser) {
    return this.service.getSettings(u.tenantId);
  }

  @Put('settings')
  saveSettings(@CurrentUser() u: AuthUser, @Body() dto: FiscalSettingsDto) {
    return this.service.saveSettings(u.tenantId, dto);
  }
}
