import { randomUUID } from 'node:crypto';
import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Database } from '../database';

interface CompanyChanges {
  legalName?: string;
  businessType?: 'IP' | 'TOO';
  commercialName?: string | null;
}

interface CompanyView {
  id: string;
  legalName: string;
  businessType: 'IP' | 'TOO';
  commercialName: string | null;
  createdAt: Date;
  updatedAt: Date;
  role: 'owner' | 'member';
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
    c.created_at AS "createdAt",
    c.updated_at AS "updatedAt",
    m.role
  FROM companies c
  JOIN company_members m ON m.company_id = c.id AND m.user_id = $1
`;

@Injectable()
export class CompaniesService {
  constructor(private readonly database: Database) {}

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
  ) {
    const id = randomUUID();
    return this.inCompanyContext(userId, id, async (client) => {
      await client.query(
        'INSERT INTO companies (id, legal_name, business_type, commercial_name) VALUES ($1, $2, $3, $4)',
        [id, input.legalName, input.businessType, input.commercialName ?? null],
      );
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
             updated_at = now()
         WHERE id = $1`,
        [id, input.legalName, input.businessType, input.commercialName !== undefined, input.commercialName],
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
      throw error;
    }
  }
}
