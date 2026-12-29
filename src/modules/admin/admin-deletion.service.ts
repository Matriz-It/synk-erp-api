import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { UserRole } from '../../core/enums/enums';

/**
 * Tabelas com dados de empresa, na ordem em que precisam ser apagadas
 * (filhas antes das mães). Itens de pedido, nota, orçamento e compra, e os
 * movimentos e composições de produto, saem por CASCADE ou por passo próprio.
 *
 * Ao criar uma tabela nova com `tenant_id`, inclua-a aqui.
 */
const TENANT_TABLES = [
  'nfes',
  'orders',
  'quotes',
  'purchase_orders',
  'receivables',
  'bills',
  'cash_entries',
  'products',
  'services',
  'clients',
  'suppliers',
  'faturas',
  'tenant_configs',
  'marketplace_integrations',
] as const;

export interface DeletedTenantSummary {
  tenants: { id: string; name: string }[];
  usersDeleted: number;
  usersKept: number;
}

/**
 * Exclusões definitivas do painel do dono da plataforma. Tudo em uma
 * transação: ou apaga tudo, ou nada.
 */
@Injectable()
export class AdminDeletionService {
  private readonly logger = new Logger(AdminDeletionService.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * Exclui a empresa e todos os seus dados. Se for a principal de um grupo,
   * as empresas incluídas no plano dela vão junto. `confirmName` precisa ser
   * igual ao nome da empresa (proteção contra exclusão por engano).
   */
  async deleteTenant(
    id: string,
    confirmName: string,
  ): Promise<DeletedTenantSummary> {
    return this.dataSource.transaction(async (em) => {
      const [tenant] = await em.query<
        { id: string; name: string; parent_tenant_id: string | null }[]
      >(
        `SELECT id, name, parent_tenant_id FROM tenants WHERE id = $1 FOR UPDATE`,
        [id],
      );
      if (!tenant) throw new NotFoundException('Empresa não encontrada');
      if (confirmName.trim() !== tenant.name.trim()) {
        throw new BadRequestException(
          'O nome digitado não confere com o nome da empresa.',
        );
      }

      const children = tenant.parent_tenant_id
        ? []
        : await em.query<{ id: string; name: string }[]>(
            `SELECT id, name FROM tenants WHERE parent_tenant_id = $1`,
            [id],
          );
      const doomed = [{ id: tenant.id, name: tenant.name }, ...children];
      const ids = doomed.map((t) => t.id);

      const users = await this.settleUsers(em, ids);
      await this.deleteTenantData(em, ids);
      await em.query(`DELETE FROM tenants WHERE id = ANY($1)`, [ids]);

      this.logger.warn(
        `Empresa excluída pelo admin: ${doomed.map((t) => t.name).join(', ')} (${users.deleted} usuários)`,
      );
      return {
        tenants: doomed,
        usersDeleted: users.deleted,
        usersKept: users.kept,
      };
    });
  }

  /**
   * Exclui um usuário. O único dono de uma empresa não pode ser excluído
   * sozinho: a empresa ficaria sem ninguém com acesso total.
   */
  async deleteUser(id: string): Promise<void> {
    await this.dataSource.transaction(async (em) => {
      const [user] = await em.query<
        { id: string; tenant_id: string; role: UserRole }[]
      >(`SELECT id, tenant_id, role FROM users WHERE id = $1 FOR UPDATE`, [id]);
      if (!user) throw new NotFoundException('Usuário não encontrado');

      // Empresas em que esta pessoa é dona: a de origem e as das associações
      const owned = await em.query<{ tenant_id: string; name: string }[]>(
        `SELECT t.id AS tenant_id, t.name FROM tenants t
          WHERE (t.id = $1 AND $2 = 'proprietario')
             OR t.id IN (SELECT tenant_id FROM user_tenants WHERE user_id = $3 AND role = 'proprietario')`,
        [user.tenant_id, user.role, id],
      );
      for (const t of owned) {
        if ((await this.ownerCount(em, t.tenant_id, id)) === 0) {
          throw new ConflictException(
            `Esta pessoa é a única dona de "${t.name}". Para removê-la, exclua a empresa.`,
          );
        }
      }

      await this.clearUserReferences(em, [id]);
      await em.query(`DELETE FROM users WHERE id = $1`, [id]);
    });
  }

  // ── Internos ────────────────────────────────────────────────

  /**
   * Usuários cuja empresa de origem será apagada: quem participa de outra
   * empresa que fica passa a ter aquela como origem; os demais são apagados.
   */
  private async settleUsers(
    em: EntityManager,
    ids: string[],
  ): Promise<{ deleted: number; kept: number }> {
    const users = await em.query<{ id: string }[]>(
      `SELECT id FROM users WHERE tenant_id = ANY($1)`,
      [ids],
    );
    let kept = 0;
    const toDelete: string[] = [];
    for (const u of users) {
      const [other] = await em.query<{ tenant_id: string; role: UserRole }[]>(
        `SELECT tenant_id, role FROM user_tenants
          WHERE user_id = $1 AND NOT (tenant_id = ANY($2))
          ORDER BY created_at LIMIT 1`,
        [u.id, ids],
      );
      if (other) {
        await em.query(
          `UPDATE users SET tenant_id = $2, role = $3 WHERE id = $1`,
          [u.id, other.tenant_id, other.role],
        );
        await em.query(
          `DELETE FROM user_tenants WHERE user_id = $1 AND tenant_id = $2`,
          [u.id, other.tenant_id],
        );
        kept++;
      } else {
        toDelete.push(u.id);
      }
    }
    if (toDelete.length) {
      await this.clearUserReferences(em, toDelete);
      await em.query(`DELETE FROM users WHERE id = ANY($1)`, [toDelete]);
    }
    return { deleted: toDelete.length, kept };
  }

  private async deleteTenantData(em: EntityManager, ids: string[]) {
    await em.query(
      `DELETE FROM marketplace_notifications WHERE integration_id IN
         (SELECT id FROM marketplace_integrations WHERE tenant_id = ANY($1))`,
      [ids],
    );
    // A composição aponta para a matéria-prima com RESTRICT: sai antes dos produtos
    await em.query(
      `DELETE FROM product_components WHERE product_id IN
         (SELECT id FROM products WHERE tenant_id = ANY($1))
         OR material_id IN (SELECT id FROM products WHERE tenant_id = ANY($1))`,
      [ids],
    );
    for (const table of TENANT_TABLES) {
      await em.query(`DELETE FROM "${table}" WHERE tenant_id = ANY($1)`, [ids]);
    }

    // Rede de segurança: tabela nova com tenant_id que ainda não entrou na lista
    const known = new Set<string>([...TENANT_TABLES, 'users', 'user_tenants']);
    const others = await em.query<{ table_name: string }[]>(
      `SELECT table_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND column_name = 'tenant_id'`,
    );
    for (const { table_name } of others) {
      if (known.has(table_name)) continue;
      this.logger.warn(
        `Tabela "${table_name}" fora da lista de exclusão: incluir em TENANT_TABLES`,
      );
      await em.query(
        `DELETE FROM "${table_name.replace(/"/g, '""')}" WHERE tenant_id = ANY($1)`,
        [ids],
      );
    }
  }

  /** Tira o usuário das configurações que apontam para ele (sem chave estrangeira). */
  private async clearUserReferences(em: EntityManager, userIds: string[]) {
    await em.query(
      `UPDATE marketplace_integrations
          SET settings = jsonb_set(settings, '{sellerUserId}', 'null'::jsonb)
        WHERE settings->>'sellerUserId' = ANY($1)`,
      [userIds],
    );
  }

  /** Quantos donos a empresa tem além de `exceptUserId`. */
  private async ownerCount(
    em: EntityManager,
    tenantId: string,
    exceptUserId: string,
  ): Promise<number> {
    const [row] = await em.query<{ n: number }[]>(
      `SELECT (
         (SELECT COUNT(*) FROM users WHERE tenant_id = $1 AND role = 'proprietario' AND id <> $2)
       + (SELECT COUNT(*) FROM user_tenants WHERE tenant_id = $1 AND role = 'proprietario' AND user_id <> $2)
       )::int AS n`,
      [tenantId, exceptUserId],
    );
    return row?.n ?? 0;
  }
}
