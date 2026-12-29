import { Controller, Get, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { SkipBillingGate } from '../../common/decorators/skip-billing-gate.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { PlansService } from './plans.service';

@Controller('plans')
@SkipBillingGate()
export class PlansController {
  constructor(private readonly service: PlansService) {}

  /** Público: planos à venda (landing e tela de plano). */
  @Get()
  async list() {
    const plans = await this.service.listActive();
    return plans.map((p) => this.service.toView(p));
  }

  /** Plano da empresa logada, com uso atual e as opções de troca. */
  @Get('current')
  @UseGuards(JwtAuthGuard)
  async current(@CurrentUser() u: AuthUser) {
    const eff = await this.service.effective(u.tenantId);
    const [usage, offering] = await Promise.all([
      this.service.usage(eff),
      this.service.listActive(),
    ]);
    const isChild = eff.root.id !== eff.tenant.id;
    return {
      plan: this.service.toView(eff.plan),
      cycle: eff.cycle,
      monthlyPrice: eff.monthlyPrice,
      negotiatedPrice: eff.root.customMonthlyPrice !== null,
      billingExempt: eff.root.billingExempt,
      managedBy: isChild ? { id: eff.root.id, name: eff.root.name } : null,
      limits: eff.limits,
      usage,
      offering: offering.map((p) => this.service.toView(p)),
    };
  }
}
