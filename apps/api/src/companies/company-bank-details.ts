import {
  BadRequestException, Body, Controller, ForbiddenException, Get, Header, NotFoundException,
  Param, ParseUUIDPipe, Put, Req, UseGuards,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { Database } from '../database';

export interface BankDetails {
  bankName: string;
  iban: string;
  bic: string;
}

function readBankDetails(body: unknown): BankDetails {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('Укажите реквизиты банка.');
  const data = body as Record<string, unknown>;
  if (Object.keys(data).some((key) => !['bankName', 'iban', 'bic'].includes(key))) {
    throw new BadRequestException('Допустимы название банка, ИИК и БИК.');
  }
  const bankName = typeof data.bankName === 'string' ? data.bankName.trim() : '';
  const iban = typeof data.iban === 'string' ? data.iban.replace(/\s/g, '').toUpperCase() : '';
  const bic = typeof data.bic === 'string' ? data.bic.trim().toUpperCase() : '';
  if (!bankName || [...bankName].length > 160 || /[\p{Cc}\p{Cf}]/u.test(bankName) ||
      Buffer.from(bankName).toString() !== bankName) {
    throw new BadRequestException('Введите название банка длиной до 160 символов.');
  }
  if (!validIban(iban)) throw new BadRequestException('Проверьте ИИК. Нужен действительный по формату IBAN Казахстана.');
  if (!/^[A-Z0-9]{4}KZ[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(bic)) {
    throw new BadRequestException('Введите БИК казахстанского банка из 8 или 11 символов.');
  }
  return { bankName, iban, bic };
}

function validIban(value: string) {
  if (!/^KZ[0-9]{5}[A-Z0-9]{13}$/.test(value)) return false;
  const digits = Number(value.slice(2, 4));
  if (digits < 2 || digits > 98) return false;
  let remainder = 0;
  for (const char of value.slice(4) + value.slice(0, 4)) {
    remainder = char <= '9'
      ? (remainder * 10 + char.charCodeAt(0) - 48) % 97
      : (remainder * 100 + char.charCodeAt(0) - 55) % 97;
  }
  return remainder === 1;
}

const fields = 'bank_name AS "bankName", iban, bic';

@Controller('v1/companies/:companyId/bank-details')
@UseGuards(AuthGuard)
export class CompanyBankDetailsController {
  constructor(private readonly database: Database) {}

  @Get()
  @Header('Cache-Control', 'no-store, private')
  get(@Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) company: string) {
    return this.withOwner(request.auth.userId, company, async (client) => {
      const { rows } = await client.query<BankDetails>(
        `SELECT ${fields} FROM company_bank_details WHERE company_id = $1`, [company],
      );
      return { bankDetails: rows[0] ?? null };
    });
  }

  @Put()
  @Header('Cache-Control', 'no-store, private')
  put(@Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) company: string, @Body() body: unknown) {
    return this.withOwner(request.auth.userId, company, async (client) => {
      const input = readBankDetails(body);
      const { rows } = await client.query<BankDetails>(
        `INSERT INTO company_bank_details (company_id, bank_name, iban, bic)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (company_id) DO UPDATE
         SET bank_name = EXCLUDED.bank_name, iban = EXCLUDED.iban, bic = EXCLUDED.bic, updated_at = now()
         RETURNING ${fields}`, [company, input.bankName, input.iban, input.bic],
      );
      return { bankDetails: rows[0] };
    });
  }

  private withOwner<T>(userId: string, company: string, operation: (client: PoolClient) => Promise<T>) {
    return this.database.withCompanyContext(userId, company, async (client) => {
      const { rows: [member] } = await client.query<{ role: string }>(
        'SELECT role FROM company_members WHERE user_id = $1 AND company_id = $2', [userId, company],
      );
      if (!member) throw new NotFoundException('Компания не найдена.');
      if (member.role !== 'owner') throw new ForbiddenException('Банковские реквизиты доступны владельцу компании.');
      return operation(client);
    });
  }
}
