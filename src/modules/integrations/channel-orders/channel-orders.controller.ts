import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { Roles } from '../../../common/decorators/roles.decorator';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { UserRole } from '../../../core/enums/enums';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import type { AuthUser } from '../../auth/strategies/jwt.strategy';
import { ChannelOrdersService } from './channel-orders.service';
import { OrderLabelsDto } from './labels.dto';

@Controller('channel-orders')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.PROPRIETARIO, UserRole.ADMIN, UserRole.VENDEDOR)
export class ChannelOrdersController {
  constructor(private readonly service: ChannelOrdersService) {}

  /** Etiquetas de envio (PDF ou ZPL) dos pedidos escolhidos */
  @Post('labels')
  @HttpCode(HttpStatus.OK)
  labels(@CurrentUser() user: AuthUser, @Body() dto: OrderLabelsDto) {
    return this.service.labels(
      user.tenantId,
      dto.orderIds,
      dto.format ?? 'pdf',
    );
  }

  /** Atualiza o pedido com o estado atual no canal */
  @Post(':id/refresh')
  @HttpCode(HttpStatus.OK)
  refresh(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.service.refresh(user.tenantId, id);
  }
}
