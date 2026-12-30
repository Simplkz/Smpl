import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, NotFoundException,
  Param, ParseUUIDPipe, Put, Req, UseGuards,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { Database } from '../database';
import { databaseError } from '../database-error';

// C1 / TAP-027: what a supplier company offers and where, and the categories it answers requests in.
// Read by the company's members, written by the roles that sell (071: owner, admin, sales, member). Other companies do not see it here.
export const MAX_SUPPLIER_CATEGORIES = 40;
const MAX_DESCRIPTION = 1000;
// Same rule as the request forms: contacts are disclosed only by the buyer's choice.
const contactPattern = /\+?\d[\d\s()-]{8,}\d|[^\s@]+@[^\s@]+\.[^\s@]+|https?:\/\/|www\.|(^|\D)\d{12}(\D|$)/i;

interface SupplierProfileInput {
  description: string;
  serviceArea: 'city' | 'region' | 'country';
  delivery: boolean;
  categories: string[];
  /** TAP-190: absent in a form that does not know them, and then they stay as they are. */
  brands: string[] | null;
  regions: string[] | null;
}

/** A list of different short words. */
function words(value: unknown, field: string, most: number, test: (x: string) => boolean): string[] | null {
  if (value === undefined) return null;
  const clean = Array.isArray(value) ? value.map((x) => (typeof x === 'string' ? x.trim() : '')) : [];
  if (!Array.isArray(value) || clean.length > most || !clean.every(test) || new Set(clean.map((x) => x.toLowerCase())).size !== clean.length) {
    throw new BadRequestException({ message: `${field}: up to ${most} different values`, field, statusCode: 400 });
  }
  return clean;
}

export function readSupplierProfile(input: unknown): SupplierProfileInput {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new BadRequestException('Expected a supplier profile object');
  }
  const data = input as Record<string, unknown>;
  const allowed = ['description', 'serviceArea', 'delivery', 'categories', 'brands', 'regions'];
  if (Object.keys(data).some((key) => !allowed.includes(key))) {
    throw new BadRequestException('Provide only description, serviceArea, delivery, categories, brands and regions');
  }
  const description = data.description ?? '';
  if (typeof description !== 'string' || [...description.trim()].length > MAX_DESCRIPTION || description.includes('\0')) {
    throw new BadRequestException({ message: 'description must be text up to 1000 characters', field: 'description', statusCode: 400 });
  }
  if (contactPattern.test(description)) {
    throw new BadRequestException({ message: 'No contacts in the description', field: 'description', statusCode: 400 });
  }
  const serviceArea = data.serviceArea ?? 'city';
  if (serviceArea !== 'city' && serviceArea !== 'region' && serviceArea !== 'country') {
    throw new BadRequestException({ message: 'serviceArea must be city, region or country', field: 'serviceArea', statusCode: 400 });
  }
  const delivery = data.delivery ?? false;
  if (typeof delivery !== 'boolean') {
    throw new BadRequestException({ message: 'delivery must be true or false', field: 'delivery', statusCode: 400 });
  }
  const categories = data.categories;
  if (!Array.isArray(categories) || categories.length < 1 || categories.length > MAX_SUPPLIER_CATEGORIES
      || categories.some((code) => typeof code !== 'string' || !/^[a-z][a-z0-9_]{1,39}$/.test(code))
      || new Set(categories).size !== categories.length) {
    throw new BadRequestException({ message: `categories must list 1-${MAX_SUPPLIER_CATEGORIES} different category codes`, field: 'categories', statusCode: 400 });
  }
  const brands = words(data.brands, 'brands', 50, (x) => x.length >= 1 && x.length <= 120 && !contactPattern.test(x) && !x.includes('\0'));
  const regions = words(data.regions, 'regions', 20, (x) => /^[a-z][a-z0-9_-]{1,39}$/.test(x));
  return { description: description.trim(), serviceArea, delivery, categories: categories as string[], brands, regions };
}

@Controller('v1/companies/:companyId/supplier-profile')
@UseGuards(AuthGuard)
export class SupplierProfileController {
  constructor(private readonly database: Database) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  get(@Req() request: AuthenticatedRequest, @Param('companyId', new ParseUUIDPipe({ version: '4' })) companyId: string) {
    return this.database.withCompanyContext(request.auth.userId, companyId, async (client) => {
      await this.company(client, companyId);
      return this.read(client, companyId);
    });
  }

  @Put()
  @Header('Cache-Control', 'no-store')
  put(
    @Req() request: AuthenticatedRequest,
    @Param('companyId', new ParseUUIDPipe({ version: '4' })) companyId: string,
    @Body() input: unknown,
  ) {
    const profile = readSupplierProfile(input);
    return this.database.withCompanyContext(request.auth.userId, companyId, async (client) => {
      await this.company(client, companyId);
      const { rows: [{ allowed }] } = await client.query<{ allowed: boolean }>('SELECT public.rfq_supplier_editor($1) AS allowed', [companyId]);
      if (!allowed) throw new ForbiddenException('Your role does not allow this');

      const { rows: known } = await client.query<{ code: string }>(
        'SELECT code FROM rfq_categories WHERE active AND code = ANY($1::text[])', [profile.categories],
      );
      if (known.length !== profile.categories.length) {
        throw new BadRequestException({ message: 'Unknown category', field: 'categories', statusCode: 400 });
      }
      if (profile.regions?.length) {
        const { rows: [{ n }] } = await client.query<{ n: number }>('SELECT count(*)::integer AS n FROM regions WHERE code = ANY($1::text[])', [profile.regions]);
        if (n !== profile.regions.length) throw new BadRequestException({ message: 'Unknown region', field: 'regions', statusCode: 400 });
      }
      await client.query(
        `INSERT INTO supplier_profiles (company_id, description, service_area, delivery) VALUES ($1, $2, $3, $4)
         ON CONFLICT (company_id) DO UPDATE
           SET description = EXCLUDED.description, service_area = EXCLUDED.service_area,
               delivery = EXCLUDED.delivery, updated_at = now()`,
        [companyId, profile.description, profile.serviceArea, profile.delivery],
      );
      if (profile.brands || profile.regions) {
        await client.query('UPDATE supplier_profiles SET brands = coalesce($2::text[], brands), regions = coalesce($3::text[], regions) WHERE company_id = $1', [companyId, profile.brands, profile.regions]);
      }
      await client.query('DELETE FROM supplier_categories WHERE company_id = $1 AND NOT (category_code = ANY($2::text[]))',
        [companyId, profile.categories]);
      await client.query(
        `INSERT INTO supplier_categories (company_id, category_code) SELECT $1, unnest($2::text[])
         ON CONFLICT DO NOTHING`,
        [companyId, profile.categories],
      );
      return this.read(client, companyId);
    });
  }

  // The company in the context, if the user is a member; only supplier companies have a profile.
  private async company(client: PoolClient, companyId: string) {
    const { rows: [company] } = await client.query<{ isSupplier: boolean }>(
      `SELECT c.is_supplier AS "isSupplier" FROM companies c
       JOIN company_members m ON m.company_id = c.id AND m.user_id = nullif(current_setting('smpl.user_id', true), '')::uuid
       WHERE c.id = $1`,
      [companyId],
    );
    if (!company) throw new NotFoundException('Company not found');
    // The profile belongs to RFQ: categories by which buyers' requests find the supplier.
    await client.query("SELECT public.rfq_require($1::uuid, 'read')", [companyId]).catch(databaseError);
    if (!company.isSupplier) throw new ConflictException('The company is not a supplier');
  }

  private async read(client: PoolClient, companyId: string) {
    const { rows: [profile] } = await client.query(
      `SELECT description, service_area AS "serviceArea", delivery, updated_at AS "updatedAt", brands, regions
       FROM supplier_profiles WHERE company_id = $1`,
      [companyId],
    );
    const { rows } = await client.query<{ code: string }>(
      `SELECT s.category_code AS code FROM supplier_categories s JOIN rfq_categories c ON c.code = s.category_code
       WHERE s.company_id = $1 ORDER BY c.sort, c.code`,
      [companyId],
    );
    return {
      description: profile?.description ?? '',
      serviceArea: profile?.serviceArea ?? 'city',
      delivery: profile?.delivery ?? false,
      categories: rows.map((row) => row.code),
      updatedAt: profile?.updatedAt ?? null,
      brands: profile?.brands ?? [],
      regions: profile?.regions ?? [],
    };
  }
}
