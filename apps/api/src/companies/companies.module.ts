import {
  BadRequestException,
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
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database';
import { CompaniesService } from './companies.service';
import { CompanyBankDetailsController } from './company-bank-details';

function readChanges(input: unknown) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new BadRequestException('Expected a company object');
  }

  const data = input as Record<string, unknown>;
  const keys = Object.keys(data);
  if (keys.length === 0 || keys.some((key) => !['legalName', 'businessType', 'commercialName'].includes(key))) {
    throw new BadRequestException('Provide legalName, businessType or commercialName');
  }

  const legalName = Object.hasOwn(data, 'legalName') ? readName(data.legalName, 'legalName') : undefined;
  const commercialName = data.commercialName;
  const businessType = Object.hasOwn(data, 'businessType') ? readBusinessType(data.businessType) : undefined;

  return {
    legalName,
    businessType,
    commercialName: commercialName === null || commercialName === undefined
      ? commercialName
      : readName(commercialName, 'commercialName'),
  };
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

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@Req() request: AuthenticatedRequest) {
    return { items: await this.companies.list(request.auth.userId) };
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  create(@Req() request: AuthenticatedRequest, @Body() input: unknown) {
    const { legalName, businessType, commercialName } = readChanges(input);
    if (legalName === undefined || businessType === undefined) {
      throw new BadRequestException('legalName and businessType are required');
    }
    return this.companies.create(request.auth.userId, { legalName, businessType, commercialName });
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
  controllers: [CompaniesController, CompanyBankDetailsController],
  providers: [CompaniesService],
})
export class CompaniesModule {}
