import { ConflictException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { DEFAULT_PLAN_CODE } from '../../core/constants/billing.constants';
import { TenantSegment, UserRole } from '../../core/enums/enums';
import { Tenant } from './entities/tenant.entity';
import { UserTenant } from './entities/user-tenant.entity';

export interface TenantMembership {
  tenant: Tenant;
  role: UserRole;
}

@Injectable()
export class TenantsService {
  constructor(
    @InjectRepository(Tenant)
    private readonly repo: Repository<Tenant>,
    @InjectRepository(UserTenant)
    private readonly membershipRepo: Repository<UserTenant>,
  ) {}

  async create(
    name: string,
    document?: string,
    segmento?: TenantSegment,
  ): Promise<Tenant> {
    const normalized = await this.assertDocumentAvailable(document);
    return this.repo.save(this.buildTenant(name, normalized, segmento));
  }

  /**
   * Cria uma empresa nova já vinculada ao usuário como proprietário.
   * Tenant e vínculo são gravados na mesma transação.
   */
  async createForUser(
    userId: string,
    name: string,
    document?: string,
    segmento?: TenantSegment,
    parentTenantId?: string,
  ): Promise<Tenant> {
    const normalized = await this.assertDocumentAvailable(document);
    return this.repo.manager.transaction(async (em) => {
      const tenant = await em.save(
        this.buildTenant(name, normalized, segmento, parentTenantId),
      );
      await em.save(
        em.create(UserTenant, {
          userId,
          tenantId: tenant.id,
          role: UserRole.PROPRIETARIO,
        }),
      );
      return tenant;
    });
  }

  findById(id: string): Promise<Tenant | null> {
    return this.repo.findOneBy({ id });
  }

  async updateSegmento(id: string, segmento: TenantSegment): Promise<void> {
    await this.repo.update({ id }, { segmento });
  }

  /**
   * Todas as empresas que o usuário pode acessar: a de origem
   * (`users.tenant_id`, com o papel de `users.role`) seguida das adicionais.
   */
  async listForUser(user: {
    id: string;
    tenantId: string;
    role: UserRole;
  }): Promise<TenantMembership[]> {
    const extras = await this.membershipRepo.find({
      where: { userId: user.id },
    });
    const roleByTenant = new Map<string, UserRole>([
      [user.tenantId, user.role],
    ]);
    for (const m of extras)
      if (!roleByTenant.has(m.tenantId)) roleByTenant.set(m.tenantId, m.role);

    const tenants = await this.repo.findBy({
      id: In([...roleByTenant.keys()]),
    });
    const byId = new Map(tenants.map((t) => [t.id, t]));

    return [...roleByTenant.entries()]
      .filter(([id]) => byId.has(id))
      .map(([id, role]) => ({ tenant: byId.get(id)!, role }));
  }

  /** Papel do usuário na empresa, ou null se ele não tiver acesso a ela. */
  async findRoleForUser(
    user: { id: string; tenantId: string; role: UserRole },
    tenantId: string,
  ): Promise<UserRole | null> {
    if (tenantId === user.tenantId) return user.role;
    const membership = await this.membershipRepo.findOneBy({
      userId: user.id,
      tenantId,
    });
    return membership?.role ?? null;
  }

  private async assertDocumentAvailable(
    document?: string,
  ): Promise<string | null> {
    const normalized = document ? document.replace(/\D/g, '') : null;
    if (normalized) {
      const existing = await this.repo.findOneBy({ document: normalized });
      if (existing) throw new ConflictException('CNPJ já cadastrado');
    }
    return normalized;
  }

  /**
   * Empresa nova começa no plano gratuito (sem teste nem cobrança). Com
   * `parentTenantId`, vira filha: usa o plano e a cobrança da principal.
   */
  private buildTenant(
    name: string,
    document: string | null,
    segmento?: TenantSegment,
    parentTenantId?: string,
  ): Tenant {
    return this.repo.create({
      name,
      document,
      segmento: segmento ?? null,
      planCode: DEFAULT_PLAN_CODE,
      parentTenantId: parentTenantId ?? null,
      trialEndsAt: null,
    });
  }
}
