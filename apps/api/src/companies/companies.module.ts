import {
  BadRequestException, HttpCode, NotFoundException,
  Body,
  Controller,
  Get,
  Header,
  Module,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { interpret } from '../intelligence/intent';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database';
import { CompaniesService } from './companies.service';
import { CompanyBankDetailsController } from './company-bank-details';
import { readConnection, readService, ServicesController } from './services';
import { SupplierProfileController } from './supplier-profile';
import { TeamController, TeamService } from './team';

function readChanges(input: unknown) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new BadRequestException('Expected a company object');
  }

  const data = input as Record<string, unknown>;
  const keys = Object.keys(data);
  const allowed = ['legalName', 'businessType', 'commercialName', 'cityCode', 'isBuyer', 'isSupplier'];
  if (keys.length === 0 || keys.some((key) => !allowed.includes(key))) {
    throw new BadRequestException('Provide legalName, businessType, commercialName, cityCode, isBuyer or isSupplier');
  }

  const legalName = Object.hasOwn(data, 'legalName') ? readName(data.legalName, 'legalName') : undefined;
  const commercialName = data.commercialName;
  const businessType = Object.hasOwn(data, 'businessType') ? readBusinessType(data.businessType) : undefined;

  // C1 / TAP-027: buyer and supplier roles and the city; the database accepts only served cities.
  const cityCode = Object.hasOwn(data, 'cityCode') ? readCode(data.cityCode) : undefined;
  const isBuyer = Object.hasOwn(data, 'isBuyer') ? readFlag(data.isBuyer, 'isBuyer') : undefined;
  const isSupplier = Object.hasOwn(data, 'isSupplier') ? readFlag(data.isSupplier, 'isSupplier') : undefined;
  if (isBuyer === false && isSupplier === false) {
    throw new BadRequestException('A company is a buyer, a supplier or both');
  }

  return {
    legalName,
    businessType,
    cityCode,
    isBuyer,
    isSupplier,
    commercialName: commercialName === null || commercialName === undefined
      ? commercialName
      : readName(commercialName, 'commercialName'),
  };
}

function readCode(value: unknown) {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9_]{1,39}$/.test(value)) {
    throw new BadRequestException('cityCode must be a city code');
  }
  return value;
}

function readFlag(value: unknown, field: string) {
  if (typeof value !== 'boolean') {
    throw new BadRequestException(`${field} must be true or false`);
  }
  return value;
}

function readBusinessType(value: unknown): 'IP' | 'TOO' {
  if (value !== 'IP' && value !== 'TOO') {
    throw new BadRequestException('businessType must be IP or TOO');
  }
  return value;
}

function readName(value: unknown, field: string) {
  if (typeof value !== 'string') {
    throw new BadRequestException(`${field} must be a string`);
  }

  const name = value.trim();
  if (!name || [...name].length > 250 || name.includes('\0')) {
    throw new BadRequestException(`${field} must contain 1–250 characters`);
  }
  return name;
}

@Controller('v1/companies')
@UseGuards(AuthGuard)
class CompaniesController {
  constructor(private readonly companies: CompaniesService) {}

  // Parse only the caller's words. No free-form input or draft is persisted.
  @Post(':id/intent')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async interpretTask(@Req() request: AuthenticatedRequest, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() input: unknown) {
    const membership = (await this.companies.list(request.auth.userId)).find(c => c.id === id)?.services?.rfq;
    if (membership?.status !== 'active' || !['admin', 'procurement', 'member', 'sales'].includes(membership.role ?? '')) throw new NotFoundException();
    try { return interpret(input); }
    catch { throw new BadRequestException({ message: 'Invalid task', field: 'text', statusCode: 400 }); }
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@Req() request: AuthenticatedRequest) {
    // Whether this server has plans at all goes with the list: the site need not ask for it separately (TAP-103).
    const [items, plans, research, invites, deals] = await Promise.all([this.companies.list(request.auth.userId), this.companies.plansEnabled(), this.companies.researchEnabled(), this.companies.invitesEnabled(), this.companies.dealsEnabled()]);
    return { items, plans, research, invites, deals };
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  create(@Req() request: AuthenticatedRequest, @Body() input: unknown) {
    // A company is created together with the price requests; the old way says nothing about them.
    const { service, authority, rules, ...details } = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    const changes = readChanges(Array.isArray(input) ? input : details);
    const chosen = service === undefined ? 'rfq' : readService(service);
    const connection = service === undefined ? { implied: true } : readConnection({ authority, rules });
    const { legalName, businessType } = changes;
    if (legalName === undefined || businessType === undefined) {
      throw new BadRequestException('legalName and businessType are required');
    }
    return this.companies.create(request.auth.userId, { ...changes, legalName, businessType }, chosen, connection);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  get(@Req() request: AuthenticatedRequest, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.companies.get(request.auth.userId, id);
  }

  @Get(':id/subscription')
  @Header('Cache-Control', 'no-store, private')
  subscription(@Req() request: AuthenticatedRequest, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.companies.subscription(request.auth.userId, id);
  }

  @Get(':id/subscription/payments')
  @Header('Cache-Control', 'no-store, private')
  subscriptionPayments(@Req() request: AuthenticatedRequest, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.companies.subscriptionPayments(request.auth.userId, id);
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  update(
    @Req() request: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: unknown,
  ) {
    return this.companies.update(request.auth.userId, id, readChanges(input));
  }
}

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [CompaniesController, CompanyBankDetailsController, ServicesController, SupplierProfileController, TeamController],
  providers: [CompaniesService, TeamService],
})
export class CompaniesModule {}
