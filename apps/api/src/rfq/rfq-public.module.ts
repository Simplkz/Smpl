import { BadRequestException, Controller, Get, Header, Module, NotFoundException, Param, Query } from '@nestjs/common';
import { Database, DatabaseModule } from '../database';

// D2 / TAP-032: the public request feed for visitors without an account. A separate minimal projection built by the
// database (migrations/057_public_feed.sql): no company, contact, budget, payment terms, description or brands; only
// moderated open requests. Answers are the same for everyone, so they may be cached briefly.
const cache = 'public, max-age=60';
const code = /^[a-z][a-z0-9_]{1,39}$/;

function readCode(value: unknown, field: string): string | null {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || !code.test(value)) {
    throw new BadRequestException({ message: 'Invalid field', field, statusCode: 400 });
  }
  return value;
}

function readBefore(value: unknown): string | null {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || value.length > 40 || Number.isNaN(Date.parse(value))) {
    throw new BadRequestException({ message: 'Invalid field', field: 'before', statusCode: 400 });
  }
  return new Date(value).toISOString();
}

// Search words (TAP-037, migrations/060_public_feed_search.sql): up to 100 characters, the first 5 words.
function readSearch(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.length > 100) {
    throw new BadRequestException({ message: 'Invalid field', field: 'q', statusCode: 400 });
  }
  const words = value.trim().split(/\s+/).filter(Boolean).slice(0, 5);
  return words.length ? words.join(' ') : null;
}

@Controller('v1/public/requests')
export class PublicRequestsController {
  constructor(private readonly database: Database) {}

  @Get()
  @Header('Cache-Control', cache)
  async feed(@Query('category') category: unknown, @Query('city') city: unknown, @Query('before') before: unknown, @Query('q') q: unknown, @Query('from') from: unknown) {
    // TAP-192: the front page asks for its three requests with a mark; that is a visit, counted for the day and tied to nobody.
    if (from === 'home') this.database.pool.query("SELECT public.product_count('home')").catch(() => undefined);
    const { rows: [{ items }] } = await this.database.pool.query(
      'SELECT public.rfq_public_feed($1, $2, $3::timestamptz, $4) AS items',
      [readCode(category, 'category'), readCode(city, 'city'), readBefore(before), readSearch(q)],
    );
    return { items };
  }

  @Get(':publicNo')
  @Header('Cache-Control', cache)
  async request(@Param('publicNo') publicNo: string) {
    if (!/^OM-\d{4}-\d{6}$/.test(publicNo)) throw new NotFoundException('Request not found');
    const { rows: [{ item }] } = await this.database.pool.query('SELECT public.rfq_public_request($1) AS item', [publicNo]);
    if (!item) throw new NotFoundException('Request not found');
    return item;
  }
}

@Module({ imports: [DatabaseModule], controllers: [PublicRequestsController] })
export class RfqPublicModule {}
