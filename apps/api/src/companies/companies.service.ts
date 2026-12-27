import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Database } from '../database';
import { databaseError } from '../database-error';
import { type CompanyServices, type ServiceName } from './services';

interface CompanyChanges {
  legalName?: string;
  businessType?: 'IP' | 'TOO';
  commercialName?: string | null;
  cityCode?: string;
  isBuyer?: boolean;
  isSupplier?: boolean;
}

interface CompanyView {
  id: string;
  legalName: string;
  businessType: 'IP' | 'TOO';
  commercialName: string | null;
  cityCode: string;
  isBuyer: boolean;
  isSupplier: boolean;
  createdAt: Date;
  updatedAt: Date;
  /** The role in the company itself; what the person may do in a service is in `services`. */
  role: 'owner' | 'admin' | 'procurement' | 'sales' | 'viewer' | 'member';
  services: CompanyServices;
}

interface CompanySubscription {
  plan: string;
  activeProductLimit: number;
  activeProducts: number;
  status: 'active' | 'grace' | 'paused' | 'inactive';
  graceEndsAt: string | null;
  periods: Array<{ plan: string; startedAt: string; endedAt: string | null }>;
}

const selectCompanies = `
  SELECT c.id,
    c.legal_name AS "legalName",
    c.business_type AS "businessType",
    c.commercial_name AS "commercialName",
    c.city_code AS "cityCode",
    c.is_buyer AS "isBuyer",
    c.is_supplier AS "isSupplier",
    c.created_at AS "createdAt",
    c.updated_at AS "updatedAt",
    m.role,
    public.company_services(c.id) AS services
  FROM companies c
  JOIN company_members m ON m.company_id = c.id AND m.user_id = $1
`;

@Injectable()
export class CompaniesService {
  constructor(private readonly database: Database) {}

  async dealsEnabled() {
    const { rows: [{ enabled }] } = await this.database.pool.query<{ enabled: boolean }>('SELECT public.deals_enabled() AS enabled');
    return enabled;
  }

  async invitesEnabled() {
    const { rows: [{ enabled }] } = await this.database.pool.query<{ enabled: boolean }>('SELECT public.invites_enabled() AS enabled');
    return enabled;
  }

  async researchEnabled() {
    const { rows: [{ enabled }] } = await this.database.pool.query<{ enabled: boolean }>('SELECT public.research_enabled() AS enabled');
    return enabled;
  }

  async plansEnabled() {
    const { rows: [{ enabled }] } = await this.database.pool.query<{ enabled: boolean }>('SELECT public.plans_enabled() AS enabled');
    return enabled;
  }

  async list(userId: string) {
    return this.inCompanyContext(userId, '', async (client) => {
      const result = await client.query<CompanyView>(
        `${selectCompanies} ORDER BY c.created_at DESC, c.id DESC`,
        [userId],
      );
      return result.rows;
    });
  }

  async create(
    userId: string,
    input: CompanyChanges & Required<Pick<CompanyChanges, 'legalName' | 'businessType'>>,
    service: ServiceName,
    connection: Record<string, unknown>,
  ) {
    const sides = { isBuyer: input.isBuyer ?? true, isSupplier: input.isSupplier ?? false };
    const id = randomUUID();
    return this.inCompanyContext(userId, id, async (client) => {
      await client.query(
        `INSERT INTO companies (id, legal_name, business_type, commercial_name, city_code, is_buyer, is_supplier)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, input.legalName, input.businessType, input.commercialName ?? null, input.cityCode ?? 'aktobe',
          sides.isBuyer, sides.isSupplier],
      );
      await client.query('SELECT public.service_connect($1, $2)', [service, { ...connection, ...sides }]);
      return this.findCompany(client, userId, id);
    });
  }

  async get(userId: string, id: string) {
    return this.inCompanyContext(userId, id, (client) => this.findCompany(client, userId, id));
  }

  subscription(userId: string, id: string) {
    return this.inCompanyContext(userId, id, async (client) => {
      const { rows: [{ data }] } = await client.query<{ data: CompanySubscription | null }>(
        'SELECT public.read_company_subscription() AS data',
      );
      if (!data) throw new NotFoundException('Компания не найдена.');
      return data;
    });
  }

  subscriptionPayments(userId: string, id: string) {
    return this.inCompanyContext(userId, id, async (client) => {
      const { rows: [{ items }] } = await client.query(
        'SELECT public.read_company_subscription_payments() AS items',
      );
      if (items === null) throw new NotFoundException('История оплат недоступна.');
      return { items };
    });
  }

  async update(userId: string, id: string, input: CompanyChanges) {
    return this.inCompanyContext(userId, id, async (client) => {
      const company = await this.findCompany(client, userId, id);
      if (company.role !== 'owner') {
        throw new ForbiddenException('Only company owners may edit the company profile');
      }

      const result = await client.query(
        `UPDATE companies
         SET legal_name = COALESCE($2, legal_name),
             business_type = COALESCE($3, business_type),
             commercial_name = CASE WHEN $4::boolean THEN $5 ELSE commercial_name END,
             city_code = COALESCE($6, city_code),
             is_buyer = COALESCE($7, is_buyer),
             is_supplier = COALESCE($8, is_supplier),
             updated_at = now()
         WHERE id = $1`,
        [id, input.legalName, input.businessType, input.commercialName !== undefined, input.commercialName,
          input.cityCode, input.isBuyer, input.isSupplier],
      );
      if (result.rowCount !== 1) {
        throw new NotFoundException('Company not found');
      }
      return this.findCompany(client, userId, id);
    });
  }

  private async findCompany(client: PoolClient, userId: string, id: string) {
    const result = await client.query<CompanyView>(`${selectCompanies} WHERE c.id = $2`, [userId, id]);
    if (result.rows.length === 0) {
      throw new NotFoundException('Company not found');
    }
    return result.rows[0];
  }

  private async inCompanyContext<T>(
    userId: string,
    companyId: string,
    operation: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.database.withCompanyContext(userId, companyId, operation);
    } catch (error) {
      if (typeof error === 'object' && error && 'code' in error && error.code === 'SM001') {
        throw new ConflictException('Company profile is locked during and after verification');
      }
      const code = typeof error === 'object' && error && 'code' in error ? error.code : undefined;
      const constraint = typeof error === 'object' && error && 'constraint' in error ? error.constraint : undefined;
      // C1: unknown or unserved city, or a company with no role.
      if (code === 'SM130' || (code === '23503' && constraint === 'companies_city_code_fkey')) {
        throw new BadRequestException('Choose a city from the list');
      }
      if (code === '23514' && constraint === 'companies_has_role') {
        throw new BadRequestException('A company is a buyer, a supplier or both');
      }
      return databaseError(error);
    }
  }
}
