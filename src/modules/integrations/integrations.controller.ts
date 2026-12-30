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
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { UserRole } from '../../core/enums/enums';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import {
  CreateIntegrationDto,
  UpdateIntegrationDto,
} from './dto/save-integration.dto';
import { ConnectStoreDto } from './dto/connect-store.dto';
import { SyncProductsDto } from './dto/sync-products.dto';
import { IntegrationsService } from './integrations.service';

const IdParam = () => Param('id', new ParseUUIDPipe());

@Controller('integrations')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.PROPRIETARIO, UserRole.ADMIN)
export class IntegrationsController {
  constructor(private readonly service: IntegrationsService) {}

  /** Catálogo de lojas + contas da empresa */
  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.service.list(user.tenantId);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateIntegrationDto) {
    return this.service.create(user.tenantId, dto);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @IdParam() id: string,
    @Body() dto: UpdateIntegrationDto,
  ) {
    return this.service.update(user.tenantId, id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentUser() user: AuthUser, @IdParam() id: string) {
    return this.service.remove(user.tenantId, id);
  }

  @Post(':id/connect')
  connect(@CurrentUser() user: AuthUser, @IdParam() id: string) {
    return this.service.connect(user.tenantId, id, user.id);
  }

  /** Site próprio: conecta pela URL da API e pela chave da loja */
  @Post(':id/store-connection')
  @HttpCode(HttpStatus.OK)
  connectStore(
    @CurrentUser() user: AuthUser,
    @IdParam() id: string,
    @Body() dto: ConnectStoreDto,
  ) {
    return this.service.connectStore(user.tenantId, id, dto.apiUrl, dto.apiKey);
  }

  /** Site próprio: vincula os produtos da loja e passa o estoque para o Synk */
  @Post(':id/sync-products')
  @HttpCode(HttpStatus.OK)
  syncProducts(
    @CurrentUser() user: AuthUser,
    @IdParam() id: string,
    @Body() dto: SyncProductsDto,
  ) {
    return this.service.syncProducts(user.tenantId, id, dto.stockSource);
  }

  @Post(':id/disconnect')
  @HttpCode(HttpStatus.OK)
  disconnect(@CurrentUser() user: AuthUser, @IdParam() id: string) {
    return this.service.disconnect(user.tenantId, id);
  }
}
