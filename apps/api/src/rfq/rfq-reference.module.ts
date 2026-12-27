import { Controller, Get, Header, Module } from '@nestjs/common';
import { Database, DatabaseModule } from '../database';

// C1 / TAP-027: public reference data for the RFQ forms: served cities, request categories, units.
// The same for every visitor, so it may be cached briefly; an older copy is shown at once while the new one is fetched.
const cache = 'public, max-age=300, stale-while-revalidate=86400';

@Controller('v1')
class RfqReferenceController {
  constructor(private readonly database: Database) {}

  @Get('cities')
  @Header('Cache-Control', cache)
  async cities() {
    const { rows } = await this.database.pool.query(
      `SELECT code, region_code AS "regionCode", jsonb_build_object('ru', name_ru, 'kk', name_kk, 'en', name_en) AS name
       FROM cities WHERE served ORDER BY sort, code`,
    );
    const { rows: regions } = await this.database.pool.query(
      `SELECT code, jsonb_build_object('ru', name_ru, 'kk', name_kk, 'en', name_en) AS name FROM regions ORDER BY sort`,
    );
    return { items: rows, regions };
  }

  @Get('rfq/categories')
  @Header('Cache-Control', cache)
  async categories() {
    const { rows } = await this.database.pool.query(
      `SELECT code, parent_code AS "parentCode", kind, jsonb_build_object('ru', name_ru, 'kk', name_kk, 'en', name_en) AS name
       FROM rfq_categories WHERE active ORDER BY sort, code`,
    );
    return { items: rows };
  }

  @Get('units')
  @Header('Cache-Control', cache)
  async units() {
    const { rows } = await this.database.pool.query(
      `SELECT code, scale, jsonb_build_object('ru', name_ru, 'kk', name_kk, 'en', name_en) AS name
       FROM rfq_units ORDER BY sort, code`,
    );
    return { items: rows };
  }
}

@Module({ imports: [DatabaseModule], controllers: [RfqReferenceController] })
export class RfqReferenceModule {}
