import {
  BadRequestException, Body, Controller, Get, Header, HttpCode, Module, Post, Req, ServiceUnavailableException,
} from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AuthRateLimit } from '../auth/auth-rate-limit';
import { Database, DatabaseModule } from '../database';

// B1 / T-004: the pilot landing page sends buyer requests and supplier interest here.
// Off unless PILOT_INTAKE=on (after GATE 0); the database also refuses everything until the operator
// registers an approved consent text. Request bodies are never logged.
export const PILOT_INTAKE_ENV = 'PILOT_INTAKE';
export const pilotIntakeEnabled = (env: NodeJS.ProcessEnv = process.env) => env[PILOT_INTAKE_ENV] === 'on';

// Light anti-spam without storing anything about the visitor: a hidden field people leave empty,
// a minimum time on the form, and the shared hashed-IP rate limit (15-minute window).
const MIN_FILL_MS = 3000;
const MAX_FILL_MS = 24 * 60 * 60 * 1000;
const PER_IP = 10;

const fields = ['kind', 'lang', 'consentVersion', 'company', 'contact', 'channel', 'need', 'category', 'qty', 'unit',
  'needBy', 'categories', 'stock'] as const;

interface IntakeRequest { ip?: string; socket?: { remoteAddress?: string } }

function readForm(body: unknown) {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new BadRequestException('Invalid form');
  const source = body as Record<string, unknown>;
  const form: Record<string, unknown> = {};
  for (const name of fields) {
    if (source[name] === undefined) continue;
    // Numbers from <input type="number"> may arrive as numbers; the database checks the text form.
    form[name] = name === 'qty' && typeof source[name] === 'number' ? String(source[name]) : source[name];
  }
  const elapsed = source.elapsedMs;
  const spam = (typeof source.website === 'string' && source.website !== '') ||
    typeof elapsed !== 'number' || !Number.isFinite(elapsed) || elapsed < MIN_FILL_MS || elapsed > MAX_FILL_MS;
  return { form, spam };
}

@Controller('v1/pilot')
class PilotIntakeController {
  constructor(private readonly database: Database, private readonly limits: AuthRateLimit) {}

  @Get('consents')
  @Header('Cache-Control', 'no-store')
  async consents() {
    const { rows: [{ versions }] } = await this.database.pool.query('SELECT public.current_pilot_consents() AS versions');
    return { versions };
  }

  @Post('leads')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  async submit(@Body() body: unknown, @Req() request: IntakeRequest) {
    await this.limits.check('pilot-lead', request.ip ?? request.socket?.remoteAddress ?? 'unknown', PER_IP);
    const { form, spam } = readForm(body);
    // A bot gets the same answer as a person, so it learns nothing about the checks.
    if (spam) return { status: 'received' };
    try {
      await this.database.pool.query('SELECT public.submit_pilot_lead($1::jsonb)', [JSON.stringify(form)]);
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
      const field = typeof error === 'object' && error !== null && 'message' in error ? String(error.message) : '';
      if (code === 'SM120') throw new BadRequestException({ message: 'Invalid field', field, statusCode: 400 });
      if (code === 'SM121') throw new ServiceUnavailableException('Pilot intake is closed');
      throw error;
    }
    return { status: 'received' };
  }
}

@Module({ imports: [AuthModule, DatabaseModule], controllers: [PilotIntakeController] })
export class PilotIntakeModule {}
