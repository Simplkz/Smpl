import { BadRequestException, Controller, Get, Header, Module, NotFoundException, Param, Query } from '@nestjs/common';
import { Database, DatabaseModule } from '../database';
import { renderStorefront, type PublicStorefront } from './storefront-page';

@Controller()
class StorefrontsController {
  constructor(private readonly database: Database) {}

  @Get('v1/storefronts/:slug')
  @Header('Cache-Control', 'no-store')
  read(@Param('slug') slug: string, @Query('after') after?: unknown) {
    return this.find(slug, after);
  }

  @Get('stores/:slug')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'")
  async page(@Param('slug') slug: string, @Query('after') after?: unknown) {
    return renderStorefront(await this.find(slug, after));
  }

  private async find(slug: string, after: unknown) {
    if (!/^shop-[0-9a-f]{32}$/.test(slug)) throw new NotFoundException('Storefront not found');
    if (after !== undefined && (typeof after !== 'string' || !/^[A-Z0-9][A-Z0-9._/-]{0,63}$/.test(after))) {
      throw new BadRequestException('Invalid storefront cursor');
    }
    const { rows: [result] } = await this.database.pool.query<{ data: PublicStorefront | null }>(
      'SELECT public.read_public_storefront($1, $2) AS data', [slug, after ?? null],
    );
    if (!result?.data) throw new NotFoundException('Storefront not found');
    return result.data;
  }
}

@Module({ imports: [DatabaseModule], controllers: [StorefrontsController] })
export class StorefrontsModule {}
