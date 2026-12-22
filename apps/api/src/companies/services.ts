import { BadRequestException, Body, Controller, Delete, Get, Header, NotFoundException, Param, ParseUUIDPipe, Patch, Put, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { Database } from '../database';
import { databaseError } from '../database-error';
import { wholesaleEnabled } from '../modules';

// CR-003 / TAP-064: the two services of Proffer. A company connects each of them by itself; the rules are in migration 082.
export const serviceNames = ['rfq', 'wholesale'] as const;
export const serviceRoles = ['admin', 'member', 'procurement', 'sales', 'viewer'] as const;
export type ServiceName = (typeof serviceNames)[number];
export type CompanyServices = Partial<Record<ServiceName, { status: 'active' | 'disconnected'; role: string | null; isBuyer: boolean; isSupplier: boolean; connectedAt: string }>>;

const uuid = new ParseUUIDPipe({ version: '4' });
const invalid = (field: string): never => { throw new BadRequestException({ message: 'Invalid field', field, statusCode: 400 }); };

/** A service this server runs; one that is switched off does not exist for a client. */
export function readService(value: unknown): ServiceName {
  if (value === 'rfq' || (value === 'wholesale' && wholesaleEnabled())) return value;
  throw new NotFoundException('Service not found');
}
/** What a company may be told about: Wholesale only while the server runs it. */
export function visibleServices(services: CompanyServices): CompanyServices {
  if (wholesaleEnabled()) return services;
  return services.rfq ? { rfq: services.rfq } : {};
}
/** {rfq: 'sales', wholesale: null}: null takes the service away. Undefined stays undefined: nothing was said about services. */
export function readServiceRoles(value: unknown, mayTakeAway: boolean): Partial<Record<ServiceName, string | null>> | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return invalid('services');
  const result: Partial<Record<ServiceName, string | null>> = {};
  for (const [name, role] of Object.entries(value)) {
    const known = role === null ? mayTakeAway : typeof role === 'string' && (serviceRoles as readonly string[]).includes(role);
    if (!known) invalid('services');
    result[readService(name)] = role;
  }
  return result;
}
export function readConnection(input: unknown) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Expected an object');
  const form = input as Record<string, unknown>;
  for (const key of Object.keys(form)) if (!['authority', 'rules', 'isBuyer', 'isSupplier'].includes(key)) invalid(key);
  for (const key of ['isBuyer', 'isSupplier']) if (form[key] !== undefined && typeof form[key] !== 'boolean') invalid(key);
  return form;
}

@Controller('v1/companies/:companyId/services')
@UseGuards(AuthGuard)
export class ServicesController {
  constructor(private readonly database: Database) {}

  private async run(request: AuthenticatedRequest, company: string, call: string, values: unknown[]) {
    try {
      return await this.database.withCompanyContext(request.auth.userId, company, async (client) => {
        await client.query("SELECT public.company_require($1::uuid, 'read')", [company]);
        const { rows: [{ services }] } = await client.query<{ services: CompanyServices }>(`SELECT public.${call} AS services`, values);
        return { services: visibleServices(services) };
      });
    } catch (error) {
      return databaseError(error);
    }
  }

  @Get()
  @Header('Cache-Control', 'no-store, private')
  list(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return this.run(request, company, 'company_services($1)', [company]);
  }

  /** Connects the service, or connects it again. The person confirms their authority and accepts the rules. */
  @Put(':service')
  @Header('Cache-Control', 'no-store, private')
  connect(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('service') service: string, @Body() body: unknown) {
    return this.run(request, company, 'service_connect($1, $2)', [readService(service), readConnection(body)]);
  }

  /** What the company does in Wholesale; for RFQ this is in the company profile. */
  @Patch('wholesale')
  @Header('Cache-Control', 'no-store, private')
  sides(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() body: unknown) {
    readService('wholesale');
    const form = readConnection(body);
    return this.run(request, company, 'service_sides($1, $2)', [form.isBuyer ?? false, form.isSupplier ?? false]);
  }

  @Delete(':service')
  @Header('Cache-Control', 'no-store, private')
  disconnect(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('service') service: string) {
    return this.run(request, company, 'service_disconnect($1)', [readService(service)]);
  }
}
