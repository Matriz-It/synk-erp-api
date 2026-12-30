import {
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { SkipBillingGate } from '../../../common/decorators/skip-billing-gate.decorator';
import { LojaPropriaService } from './loja-propria.service';

/**
 * Avisos (webhooks) enviados pelo site próprio da empresa. Rota pública: a
 * autenticidade vem da assinatura HMAC com o segredo da conta.
 */
@Controller('integrations/loja_propria')
@SkipBillingGate()
export class LojaPropriaController {
  constructor(private readonly service: LojaPropriaService) {}

  @Post('webhooks/:id')
  @HttpCode(HttpStatus.ACCEPTED)
  async webhook(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-liriou-event') event?: string,
    @Headers('x-liriou-delivery') delivery?: string,
    @Headers('x-liriou-timestamp') timestamp?: string,
    @Headers('x-liriou-signature') signature?: string,
  ) {
    await this.service.receive(
      id,
      { event, delivery, timestamp, signature },
      req.rawBody,
    );
    return { received: true };
  }
}
