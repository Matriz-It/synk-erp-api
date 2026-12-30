import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import * as forge from 'node-forge';
import { DataSource, In, Repository } from 'typeorm';
import { SecretBox } from '../../common/crypto/secret-box';
import { MARKETPLACE_CATALOG } from '../../core/constants/marketplace.constants';
import { MarketplaceIntegration } from '../integrations/entities/marketplace-integration.entity';
import { PlansService } from '../plans/plans.service';
import {
  CertificateDto,
  CreateFiscalAccountDto,
  UpdateFiscalAccountDto,
} from './dto/fiscal-account.dto';
import { FiscalSettingsDto } from './dto/fiscal-settings.dto';
import { StoreLinkDto } from './dto/stores.dto';
import { CreateTaxClassDto, UpdateTaxClassDto } from './dto/tax-class.dto';
import { FiscalAccount } from './entities/fiscal-account.entity';
import {
  DEFAULT_FISCAL_SETTINGS,
  FiscalSettings,
} from './entities/fiscal-settings.entity';
import {
  FiscalStoreLink,
  ProductValueMode,
} from './entities/fiscal-store-link.entity';
import { TaxClass } from './entities/tax-class.entity';

const digits = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '');
const trimOrNull = (v: string | null | undefined) => v?.trim() || null;

export interface StoreView {
  /** `integration:<id>` ou `company:<id>` */
  key: string;
  integrationId: string | null;
  companyId: string | null;
  platform: string;
  name: string;
  /** Empresa do Synk dona da loja */
  companyName: string;
  productValue?: ProductValueMode;
  fiscalAccountId?: string | null;
  fiscalAccountName?: string | null;
}

/**
 * Configurações fiscais do grupo de empresas: contas da nota fiscal (CNPJs
 * emissores), lojas associadas, classes de impostos e configuração geral.
 * Valem para todas as empresas do grupo, qualquer que seja a selecionada.
 */
@Injectable()
export class FiscalService {
  private readonly certBox: SecretBox;

  constructor(
    config: ConfigService,
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(FiscalAccount)
    private readonly accounts: Repository<FiscalAccount>,
    @InjectRepository(FiscalStoreLink)
    private readonly links: Repository<FiscalStoreLink>,
    @InjectRepository(TaxClass)
    private readonly taxClasses: Repository<TaxClass>,
    @InjectRepository(FiscalSettings)
    private readonly settings: Repository<FiscalSettings>,
    @InjectRepository(MarketplaceIntegration)
    private readonly integrations: Repository<MarketplaceIntegration>,
    private readonly plans: PlansService,
  ) {
    this.certBox = new SecretBox(
      config.getOrThrow<string>('app.secret'),
      'fiscal-certificate',
    );
  }

  // ── Contas da nota fiscal ───────────────────────────────────

  async listAccounts(tenantId: string) {
    const { rootId, companies } = await this.plans.groupOf(tenantId);
    const rows = await this.accounts.find({
      where: { groupId: rootId },
      relations: { defaultTaxClass: true },
      order: { createdAt: 'ASC' },
    });
    const stores = await this.storeViews(rootId, companies);
    return {
      companies,
      accounts: rows.map((a) =>
        this.view(
          a,
          stores.filter((s) => s.fiscalAccountId === a.id),
        ),
      ),
    };
  }

  async getAccount(tenantId: string, id: string) {
    const { rootId, companies } = await this.plans.groupOf(tenantId);
    const row = await this.accounts
      .createQueryBuilder('a')
      .leftJoinAndSelect('a.defaultTaxClass', 't')
      .addSelect(['a.logo', 'a.nfceCsc'])
      .where('a.id = :id AND a.group_id = :rootId', { id, rootId })
      .getOne();
    if (!row)
      throw new NotFoundException('Conta da nota fiscal não encontrada');
    const stores = await this.storeViews(rootId, companies);
    return {
      ...this.view(
        row,
        stores.filter((s) => s.fiscalAccountId === row.id),
      ),
      logo: row.logo,
      hasNfceCsc: !!row.nfceCsc,
    };
  }

  async createAccount(tenantId: string, dto: CreateFiscalAccountDto) {
    const { rootId, companies } = await this.plans.groupOf(tenantId);
    const cnpj = digits(dto.cnpj);
    if (await this.accounts.existsBy({ groupId: rootId, cnpj }))
      throw new ConflictException('Já existe uma conta com este CNPJ.');
    await this.assertRefs(rootId, companies, dto);
    const saved = await this.accounts.save(
      this.accounts.create({
        ...this.normalize(dto),
        groupId: rootId,
        cnpj,
        nfceCsc: dto.nfceCsc ? this.certBox.seal(dto.nfceCsc) : null,
      }),
    );
    return this.getAccount(tenantId, saved.id);
  }

  async updateAccount(
    tenantId: string,
    id: string,
    dto: UpdateFiscalAccountDto,
  ) {
    const { rootId, companies } = await this.plans.groupOf(tenantId);
    const row = await this.owned(rootId, id);
    if (dto.cnpj !== undefined) {
      const cnpj = digits(dto.cnpj);
      if (cnpj !== row.cnpj)
        throw new BadRequestException(
          'O CNPJ não pode ser trocado. Crie outra conta para outro CNPJ.',
        );
    }
    await this.assertRefs(rootId, companies, dto);
    const { cnpj: _cnpj, nfceCsc, ...rest } = dto;
    void _cnpj;
    Object.assign(row, this.normalize(rest));
    if (nfceCsc !== undefined)
      row.nfceCsc = nfceCsc ? this.certBox.seal(nfceCsc) : null;
    await this.accounts.save(row);
    return this.getAccount(tenantId, id);
  }

  async removeAccount(tenantId: string, id: string) {
    const { rootId } = await this.plans.groupOf(tenantId);
    const row = await this.owned(rootId, id);
    await this.accounts.remove(row);
  }

  // ── Certificado A1 ──────────────────────────────────────────

  /**
   * Lê o .pfx com a senha, confere validade e CNPJ (mesma raiz do CNPJ da
   * conta) e guarda criptografado.
   */
  async setCertificate(tenantId: string, id: string, dto: CertificateDto) {
    const { rootId } = await this.plans.groupOf(tenantId);
    const row = await this.owned(rootId, id);
    const info = this.readPfx(dto.pfxBase64, dto.password);

    if (info.validTo.getTime() < Date.now())
      throw new BadRequestException(
        `Este certificado venceu em ${info.validTo.toLocaleDateString('pt-BR')}.`,
      );
    if (info.cnpj && info.cnpj.slice(0, 8) !== row.cnpj.slice(0, 8))
      throw new BadRequestException(
        `O certificado é do CNPJ ${formatCnpj(info.cnpj)}, de outra empresa. Use o certificado do CNPJ ${formatCnpj(row.cnpj)}.`,
      );

    await this.accounts.update(row.id, {
      certPfx: this.certBox.seal(dto.pfxBase64),
      certPassword: this.certBox.seal(dto.password),
      certSubject: info.subject.slice(0, 255),
      certCnpj: info.cnpj,
      certValidFrom: info.validFrom,
      certValidTo: info.validTo,
    });
    return this.getAccount(tenantId, id);
  }

  async removeCertificate(tenantId: string, id: string) {
    const { rootId } = await this.plans.groupOf(tenantId);
    const row = await this.owned(rootId, id);
    await this.accounts.update(row.id, {
      certPfx: null,
      certPassword: null,
      certSubject: null,
      certCnpj: null,
      certValidFrom: null,
      certValidTo: null,
    });
    return this.getAccount(tenantId, id);
  }

  private readPfx(base64: string, password: string) {
    let p12: forge.pkcs12.Pkcs12Pfx;
    try {
      const der = forge.util.decode64(base64.replace(/^data:[^,]*,/, ''));
      p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(der), password);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      throw new BadRequestException(
        /mac|password|integrity/i.test(msg)
          ? 'Senha do certificado incorreta.'
          : 'Não foi possível ler o arquivo. Envie o certificado A1 (.pfx ou .p12).',
      );
    }
    const keyBags =
      p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[
        forge.pki.oids.pkcs8ShroudedKeyBag
      ] ?? [];
    const certBags =
      p12.getBags({ bagType: forge.pki.oids.certBag })[
        forge.pki.oids.certBag
      ] ?? [];
    if (!keyBags.length || !certBags.length)
      throw new BadRequestException(
        'O arquivo não tem a chave privada do certificado. Exporte o A1 com a chave.',
      );
    // O certificado da empresa é o que tem a mesma localKeyId da chave
    const localKeyId = (b: forge.pkcs12.Bag): string | undefined => {
      const attrs = b.attributes as Record<string, unknown[] | undefined>;
      const v = attrs?.localKeyId?.[0];
      return typeof v === 'string' ? v : undefined;
    };
    const keyId = localKeyId(keyBags[0]);
    const bag =
      certBags.find((b) => keyId && localKeyId(b) === keyId) ?? certBags[0];
    const cert = bag.cert;
    if (!cert)
      throw new BadRequestException('Certificado não encontrado no arquivo.');

    const cnField = cert.subject.getField('CN') as { value?: unknown } | null;
    const cn = typeof cnField?.value === 'string' ? cnField.value : '';
    const subject = cert.subject.attributes
      .map((a) => `${a.shortName ?? a.name}=${String(a.value)}`)
      .join(', ');
    // e-CNPJ ICP-Brasil: "RAZAO SOCIAL:12345678000199"
    const cnpj = /(\d{14})/.exec(cn)?.[1] ?? null;
    return {
      subject: cn || subject,
      cnpj,
      validFrom: cert.validity.notBefore,
      validTo: cert.validity.notAfter,
    };
  }

  // ── Lojas associadas ────────────────────────────────────────

  /** Lojas do grupo (contas de integração + vendas do Synk de cada empresa). */
  async listStores(tenantId: string) {
    const { rootId, companies } = await this.plans.groupOf(tenantId);
    return this.storeViews(rootId, companies);
  }

  /**
   * Troca as lojas associadas da conta. Uma loja só emite por uma conta: se
   * estava em outra, passa para esta.
   */
  async setStores(tenantId: string, id: string, stores: StoreLinkDto[]) {
    const { rootId, companies } = await this.plans.groupOf(tenantId);
    await this.owned(rootId, id);
    const companyIds = new Set(companies.map((c) => c.id));
    const integrationIds = new Set(
      (
        await this.integrations.find({
          where: { tenantId: In([...companyIds]) },
          select: { id: true },
        })
      ).map((i) => i.id),
    );
    for (const s of stores) {
      if (!s.integrationId === !s.companyId)
        throw new BadRequestException(
          'Cada loja é uma conta de integração ou as vendas do Synk de uma empresa.',
        );
      if (s.integrationId && !integrationIds.has(s.integrationId))
        throw new BadRequestException('Loja não encontrada.');
      if (s.companyId && !companyIds.has(s.companyId))
        throw new BadRequestException('Empresa não encontrada.');
    }

    await this.ds.transaction(async (em) => {
      const repo = em.getRepository(FiscalStoreLink);
      await repo.delete({ fiscalAccountId: id });
      for (const s of stores) {
        await repo.delete(
          s.integrationId
            ? { integrationId: s.integrationId }
            : { companyId: s.companyId },
        );
        await repo.save(
          repo.create({
            fiscalAccountId: id,
            integrationId: s.integrationId ?? null,
            companyId: s.companyId ?? null,
            productValue: s.productValue,
          }),
        );
      }
    });
    return this.getAccount(tenantId, id);
  }

  private async storeViews(
    rootId: string,
    companies: { id: string; name: string }[],
  ): Promise<StoreView[]> {
    const companyIds = companies.map((c) => c.id);
    const nameOf = new Map(companies.map((c) => [c.id, c.name]));
    const [integrations, links, accounts] = await Promise.all([
      this.integrations.find({
        where: { tenantId: In(companyIds) },
        order: { createdAt: 'ASC' },
      }),
      this.links
        .createQueryBuilder('l')
        .innerJoin(FiscalAccount, 'a', 'a.id = l.fiscal_account_id')
        .where('a.group_id = :rootId', { rootId })
        .getMany(),
      this.accounts.find({
        where: { groupId: rootId },
        select: { id: true, razaoSocial: true },
      }),
    ]);
    const accountName = new Map(accounts.map((a) => [a.id, a.razaoSocial]));
    const linkOf = (key: string) =>
      links.find(
        (l) =>
          (l.integrationId && `integration:${l.integrationId}` === key) ||
          (l.companyId && `company:${l.companyId}` === key),
      );
    const withLink = (s: StoreView): StoreView => {
      const l = linkOf(s.key);
      return {
        ...s,
        productValue: l?.productValue,
        fiscalAccountId: l?.fiscalAccountId ?? null,
        fiscalAccountName: l
          ? (accountName.get(l.fiscalAccountId) ?? null)
          : null,
      };
    };

    return [
      ...integrations.map((i) =>
        withLink({
          key: `integration:${i.id}`,
          integrationId: i.id,
          companyId: null,
          platform: MARKETPLACE_CATALOG[i.provider]?.name ?? i.provider,
          name: i.shopName || i.description,
          companyName: nameOf.get(i.tenantId) ?? '',
        }),
      ),
      ...companies.map((c) =>
        withLink({
          key: `company:${c.id}`,
          integrationId: null,
          companyId: c.id,
          platform: 'Vendas do Synk',
          name: 'Loja padrão',
          companyName: c.name,
        }),
      ),
    ];
  }

  // ── Classes de impostos ─────────────────────────────────────

  async listTaxClasses(tenantId: string) {
    const { rootId } = await this.plans.groupOf(tenantId);
    const rows = await this.taxClasses.find({
      where: { groupId: rootId },
      order: { codigo: 'ASC' },
    });
    const usage: { id: string; n: string }[] = await this.accounts.query(
      `SELECT default_tax_class_id AS id, COUNT(*) AS n FROM fiscal_accounts
        WHERE group_id = $1 AND default_tax_class_id IS NOT NULL GROUP BY 1`,
      [rootId],
    );
    const used = new Map(usage.map((u) => [u.id, parseInt(u.n, 10)]));
    return rows.map((t) => ({
      ...this.taxView(t),
      accounts: used.get(t.id) ?? 0,
    }));
  }

  async createTaxClass(tenantId: string, dto: CreateTaxClassDto) {
    const { rootId } = await this.plans.groupOf(tenantId);
    const row = await this.taxClasses.save(
      this.taxClasses.create({ ...this.taxPatch(dto), groupId: rootId }),
    );
    return this.taxView(row);
  }

  async updateTaxClass(tenantId: string, id: string, dto: UpdateTaxClassDto) {
    const { rootId } = await this.plans.groupOf(tenantId);
    const row = await this.taxClasses.findOneBy({ id, groupId: rootId });
    if (!row) throw new NotFoundException('Classe de impostos não encontrada');
    Object.assign(row, this.taxPatch(dto));
    return this.taxView(await this.taxClasses.save(row));
  }

  async removeTaxClass(tenantId: string, id: string) {
    const { rootId } = await this.plans.groupOf(tenantId);
    const row = await this.taxClasses.findOneBy({ id, groupId: rootId });
    if (!row) throw new NotFoundException('Classe de impostos não encontrada');
    await this.taxClasses.remove(row);
  }

  private taxPatch(dto: UpdateTaxClassDto): Partial<TaxClass> {
    const patch: Partial<TaxClass> = { ...dto };
    if (dto.nome !== undefined) patch.nome = dto.nome.trim();
    if (dto.ipiCst !== undefined) patch.ipiCst = trimOrNull(dto.ipiCst);
    if (dto.infoComplementar !== undefined)
      patch.infoComplementar = trimOrNull(dto.infoComplementar);
    return patch;
  }

  private taxView(t: TaxClass) {
    return {
      id: t.id,
      codigo: t.codigo,
      nome: t.nome,
      regime: t.regime,
      naturezaOperacao: t.naturezaOperacao,
      cfopEstadual: t.cfopEstadual,
      cfopInterestadual: t.cfopInterestadual,
      origem: t.origem,
      icmsCst: t.icmsCst,
      icmsAliquota: t.icmsAliquota,
      pisCst: t.pisCst,
      pisAliquota: t.pisAliquota,
      cofinsCst: t.cofinsCst,
      cofinsAliquota: t.cofinsAliquota,
      ipiCst: t.ipiCst,
      ipiAliquota: t.ipiAliquota,
      infoComplementar: t.infoComplementar,
    };
  }

  // ── Configuração geral ──────────────────────────────────────

  async getSettings(tenantId: string) {
    const { rootId } = await this.plans.groupOf(tenantId);
    const row = await this.settings.findOneBy({ groupId: rootId });
    return { ...DEFAULT_FISCAL_SETTINGS, ...(row?.settings ?? {}) };
  }

  async saveSettings(tenantId: string, dto: FiscalSettingsDto) {
    const { rootId } = await this.plans.groupOf(tenantId);
    const current = await this.settings.findOneBy({ groupId: rootId });
    await this.settings.save(
      this.settings.create({
        groupId: rootId,
        settings: { ...(current?.settings ?? {}), ...dto },
      }),
    );
    return this.getSettings(tenantId);
  }

  // ── Apoio ───────────────────────────────────────────────────

  private async owned(rootId: string, id: string) {
    const row = await this.accounts.findOneBy({ id, groupId: rootId });
    if (!row)
      throw new NotFoundException('Conta da nota fiscal não encontrada');
    return row;
  }

  private async assertRefs(
    rootId: string,
    companies: { id: string }[],
    dto: UpdateFiscalAccountDto,
  ) {
    if (dto.companyId && !companies.some((c) => c.id === dto.companyId))
      throw new BadRequestException('Empresa não encontrada.');
    if (
      dto.defaultTaxClassId &&
      !(await this.taxClasses.existsBy({
        id: dto.defaultTaxClassId,
        groupId: rootId,
      }))
    )
      throw new BadRequestException('Classe de impostos não encontrada.');
  }

  private normalize(dto: UpdateFiscalAccountDto): Partial<FiscalAccount> {
    const out: Partial<FiscalAccount> = {};
    const str = (k: keyof UpdateFiscalAccountDto & keyof FiscalAccount) => {
      const v = dto[k];
      if (v !== undefined)
        (out as Record<string, unknown>)[k] =
          typeof v === 'string' ? v.trim() : v;
    };
    (
      [
        'razaoSocial',
        'tipo',
        'crt',
        'email',
        'logradouro',
        'numero',
        'bairro',
        'cidade',
        'ambiente',
        'nfeSerie',
        'nfeProximoNumero',
        'nfceSerie',
        'nfceProximoNumero',
        'ibsCbs',
        'active',
        'logo',
        'defaultTaxClassId',
        'companyId',
      ] as const
    ).forEach(str);
    if (dto.nomeFantasia !== undefined)
      out.nomeFantasia = trimOrNull(dto.nomeFantasia);
    if (dto.ie !== undefined)
      out.ie = /isento/i.test(dto.ie) ? 'ISENTO' : digits(dto.ie);
    if (dto.im !== undefined) out.im = trimOrNull(dto.im);
    if (dto.telefone !== undefined) out.telefone = trimOrNull(dto.telefone);
    if (dto.complemento !== undefined)
      out.complemento = trimOrNull(dto.complemento);
    if (dto.uf !== undefined) out.uf = dto.uf.toUpperCase();
    if (dto.codigoMunicipio !== undefined)
      out.codigoMunicipio = trimOrNull(dto.codigoMunicipio);
    if (dto.nfceCscId !== undefined) out.nfceCscId = trimOrNull(dto.nfceCscId);
    if (dto.cep !== undefined) {
      const c = digits(dto.cep);
      out.cep = c.length === 8 ? `${c.slice(0, 5)}-${c.slice(5)}` : c;
    }
    return out;
  }

  private view(a: FiscalAccount, stores: StoreView[]) {
    const certExpired = !!a.certValidTo && a.certValidTo.getTime() < Date.now();
    const issues: string[] = [];
    if (!stores.length)
      issues.push(
        'A conta da NF-e não está associada a nenhuma loja. Associe a loja primeiro.',
      );
    if (!a.certValidTo)
      issues.push('Envie o certificado A1 para emitir notas.');
    else if (certExpired) issues.push('O certificado A1 venceu. Envie o novo.');
    if (!a.defaultTaxClassId)
      issues.push('Escolha a classe de impostos padrão.');
    if (!a.cep || !a.logradouro || !a.cidade || !a.uf)
      issues.push('Complete o endereço da empresa.');
    return {
      id: a.id,
      razaoSocial: a.razaoSocial,
      nomeFantasia: a.nomeFantasia,
      cnpj: a.cnpj,
      tipo: a.tipo,
      crt: a.crt,
      ie: a.ie,
      im: a.im,
      email: a.email,
      telefone: a.telefone,
      ibsCbs: a.ibsCbs,
      cep: a.cep,
      logradouro: a.logradouro,
      numero: a.numero,
      complemento: a.complemento,
      bairro: a.bairro,
      cidade: a.cidade,
      uf: a.uf,
      codigoMunicipio: a.codigoMunicipio,
      ambiente: a.ambiente,
      nfeSerie: a.nfeSerie,
      nfeProximoNumero: a.nfeProximoNumero,
      nfceSerie: a.nfceSerie,
      nfceProximoNumero: a.nfceProximoNumero,
      nfceCscId: a.nfceCscId,
      companyId: a.companyId,
      defaultTaxClassId: a.defaultTaxClassId,
      defaultTaxClass: a.defaultTaxClass
        ? {
            id: a.defaultTaxClass.id,
            codigo: a.defaultTaxClass.codigo,
            nome: a.defaultTaxClass.nome,
            regime: a.defaultTaxClass.regime,
          }
        : null,
      certificate: a.certValidTo
        ? {
            subject: a.certSubject,
            cnpj: a.certCnpj,
            validFrom: a.certValidFrom,
            validTo: a.certValidTo,
            expired: certExpired,
          }
        : null,
      active: a.active,
      stores,
      issues,
      createdAt: a.createdAt,
    };
  }
}

function formatCnpj(c: string) {
  return c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
}
