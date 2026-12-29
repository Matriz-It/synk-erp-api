import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { Roles } from '../../../common/decorators/roles.decorator';
import { SkipBillingGate } from '../../../common/decorators/skip-billing-gate.decorator';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { UserRole } from '../../../core/enums/enums';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import type { AuthUser } from '../../auth/strategies/jwt.strategy';
import { CompleteOAuthDto } from '../dto/complete-oauth.dto';
import { IntegrationsService } from '../integrations.service';
import { MlNotificationsService } from './ml-notifications.service';

/** Caminho do front que conclui a conexão (com a sessão do usuário) */
const FRONT_RETURN_PATH =
  '/dashboard/configuracoes/integracoes/mercado-livre/retorno';

/**
 * Rotas chamadas pelo Mercado Livre (retorno do login e notificações) e a
 * conclusão da conexão pelo front.
 *
 * URLs a cadastrar no DevCenter do ML:
 * - Redirect: `https://<api>/api/v1/integrations/mercado_livre/callback`
 * - Notificações: `https://<api>/api/v1/integrations/mercado_livre/notifications`
 */
@Controller('integrations/mercado_livre')
@SkipBillingGate()
export class MercadoLivreController {
  constructor(
    private readonly config: ConfigService,
    private readonly integrations: IntegrationsService,
    private readonly notifications: MlNotificationsService,
  ) {}

  /** O ML devolve o navegador aqui; repassamos tudo para o front. */
  @Get('callback')
  callback(@Query() query: Record<string, string>, @Res() res: Response) {
    const params = new URLSearchParams();
    if (query.code && query.state) {
      params.set('code', query.code);
      params.set('state', query.state);
    } else {
      params.set(
        'error',
        query.error === 'access_denied'
          ? 'Autorização cancelada no Mercado Livre.'
          : query.error_description ||
              'O Mercado Livre não concluiu a autorização.',
      );
    }
    const front = this.config.getOrThrow<string>('app.frontUrl');
    res.redirect(HttpStatus.FOUND, `${front}${FRONT_RETURN_PATH}?${params}`);
  }

  @Post('complete')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.PROPRIETARIO, UserRole.ADMIN)
  complete(@CurrentUser() user: AuthUser, @Body() dto: CompleteOAuthDto) {
    return this.integrations.completeMercadoLivre(user, dto.code, dto.state);
  }

  /** Webhook do ML: responde 200 na hora e guarda para processar depois. */
  @Post('notifications')
  @HttpCode(HttpStatus.OK)
  async notify(@Body() body: Record<string, unknown>) {
    await this.notifications.receive(body ?? {});
    return { ok: true };
  }
}
