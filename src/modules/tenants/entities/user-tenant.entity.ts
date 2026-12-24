import { Column, Entity, JoinColumn, ManyToOne, Unique } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { UserRole } from '../../../core/enums/enums';
import { User } from '../../users/entities/user.entity';
import { Tenant } from './tenant.entity';

/**
 * Empresas adicionais às quais um usuário tem acesso.
 *
 * A empresa "de origem" do usuário continua em `users.tenant_id` / `users.role`
 * (é nela que ele aparece na Equipe e onde cai ao fazer login). Esta tabela só
 * registra as demais — hoje, as empresas que ele mesmo criou pelo seletor de
 * empresa do dashboard.
 */
@Entity('user_tenants')
@Unique('UQ_user_tenants_user_tenant', ['userId', 'tenantId'])
export class UserTenant extends BaseEntity {
  @Column({ name: 'user_id' })
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: User;

  @Column({ name: 'tenant_id' })
  tenantId: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenant_id' })
  tenant: Tenant;

  @Column({
    type: 'enum',
    enum: UserRole,
    enumName: 'user_tenants_role_enum',
    default: UserRole.PROPRIETARIO,
  })
  role: UserRole;
}
