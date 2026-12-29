import { IsEnum, IsString, MaxLength } from 'class-validator';
import { BillingCycle } from '../../../core/enums/enums';

/** Troca de plano feita pela própria empresa (tela Configurações → Plano). */
export class UpdatePlanoDto {
  @IsString()
  @MaxLength(40)
  plan: string;

  @IsEnum(BillingCycle)
  cycle: BillingCycle;
}
