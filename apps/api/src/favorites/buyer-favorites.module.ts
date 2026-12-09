import {
  BadRequestException, Controller, Delete, Get, Header, HttpCode, Injectable, Module,
  NotFoundException, Param, ParseUUIDPipe, Put, Query, Req, UseGuards,
} from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { AuthService } from '../auth/auth.service';
import { readSessionCookie } from '../auth/auth-tokens';
import type { AuthRequest } from '../auth/auth.types';
import { Database, DatabaseModule } from '../database';
import { renderProductCards, renderPublicPage, type PublicProduct } from '../storefronts/storefront-page';

const favoritesScript = readFileSync(join(__dirname, '../../../web/buyer-favorites.js'), 'utf8');
const publicRef = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const privateCache = 'no-store, private';
const maxStatusRefs = 50;

interface FavoritesPage {
  items: PublicProduct[];
  nextCursor: string | null;
}

@Injectable()
class BuyerFavoritesService {
  constructor(private readonly database: Database) {}

  list(userId: string, before: string | null) {
    return this.database.withCompanyContext(userId, '', async (client) => {
      const { rows: [{ data }] } = await client.query<{ data: FavoritesPage }>(
        'SELECT public.read_buyer_favorites($1) AS data', [before],
      );
      return data;
    });
  }

  status(userId: string, refs: string[]) {
    return this.database.withCompanyContext(userId, '', async (client) => {
      const { rows } = await client.query<{ product_ref: string }>(
        `SELECT product_ref FROM buyer_favorites
         WHERE user_id = $1 AND product_ref = ANY($2::uuid[])
           AND public.read_public_product(product_ref) IS NOT NULL`, [userId, refs],
      );
      return { refs: rows.map(({ product_ref }) => product_ref) };
    });
  }

  save(userId: string, ref: string) {
    return this.database.withCompanyContext(userId, '', async (client) => {
      const { rows: [{ visible }] } = await client.query<{ visible: boolean }>(
        `WITH eligible AS (
           SELECT $2::uuid AS ref WHERE public.read_public_product($2) IS NOT NULL
         ), inserted AS (
           INSERT INTO buyer_favorites (user_id, product_ref)
           SELECT $1, ref FROM eligible ON CONFLICT (user_id, product_ref) DO NOTHING
         )
         SELECT EXISTS (SELECT 1 FROM eligible) AS visible`, [userId, ref],
      );
      if (!visible) throw new NotFoundException('Товар недоступен.');
    });
  }

  remove(userId: string, ref: string) {
    return this.database.withCompanyContext(userId, '', async (client) => {
      await client.query('DELETE FROM buyer_favorites WHERE user_id = $1 AND product_ref = $2', [userId, ref]);
    });
  }
}

@Controller('v1/buyer/favorites')
@UseGuards(AuthGuard)
class BuyerFavoritesController {
  constructor(private readonly favorites: BuyerFavoritesService) {}

  @Get()
  @Header('Cache-Control', privateCache)
  list(
    @Req() request: AuthenticatedRequest, @Query('before', new ParseUUIDPipe({ optional: true })) before?: string,
  ) {
    return this.favorites.list(request.auth.userId, before ?? null);
  }

  @Get('status')
  @Header('Cache-Control', privateCache)
  status(@Req() request: AuthenticatedRequest, @Query('refs') raw: unknown) {
    if (typeof raw !== 'string' || raw.length > maxStatusRefs * 37 - 1) {
      throw new BadRequestException('Укажите товары.');
    }
    const refs = raw.split(',');
    if (refs.some((ref) => !publicRef.test(ref))) throw new BadRequestException('Укажите товары.');
    return this.favorites.status(request.auth.userId, refs);
  }

  @Put(':ref')
  @HttpCode(204)
  @Header('Cache-Control', privateCache)
  save(@Req() request: AuthenticatedRequest, @Param('ref', ParseUUIDPipe) ref: string) {
    return this.favorites.save(request.auth.userId, ref);
  }

  @Delete(':ref')
  @HttpCode(204)
  @Header('Cache-Control', privateCache)
  remove(@Req() request: AuthenticatedRequest, @Param('ref', ParseUUIDPipe) ref: string) {
    return this.favorites.remove(request.auth.userId, ref);
  }
}

@Controller()
class BuyerFavoritesPageController {
  constructor(private readonly auth: AuthService, private readonly favorites: BuyerFavoritesService) {}

  @Get('favorites')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', privateCache)
  @Header('Referrer-Policy', 'no-referrer')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  @Header('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
  async page(@Req() request: AuthRequest, @Query('before', new ParseUUIDPipe({ optional: true })) before?: string) {
    const options = { currentPage: '/favorites' } as const;
    const token = readSessionCookie(request.headers.cookie);
    const session = token ? await this.auth.getSession(token) : null;
    if (!session) {
      return renderPublicPage('Избранное', '<div class="empty-state"><p>Войдите, чтобы увидеть сохранённые товары.</p>' +
        '<a href="/?next=%2Ffavorites">Войти в Smpl</a></div>', options);
    }
    const { items, nextCursor } = await this.favorites.list(session.userId, before ?? null);
    const links = [
      before ? '<a href="/favorites">Первая страница</a>' : '',
      nextCursor ? '<a href="/favorites?before=' + encodeURIComponent(nextCursor) + '">Следующая страница</a>' : '',
    ].join('');
    const empty = before ? 'На этой странице больше нет сохранённых товаров.' : 'В избранном пока нет товаров.';
    return renderPublicPage('Избранное', `
      <section id="buyer-favorites" aria-label="Сохранённые товары">
        ${items.length ? renderProductCards(items, 'h2', true) :
          '<div class="empty-state"><p>' + empty + '</p><a href="/catalog">Перейти в каталог</a></div>'}
        ${links ? '<nav class="pages" aria-label="Страницы избранного">' + links + '</nav>' : ''}
      </section>`, { ...options, enableFavorites: items.length > 0 });
  }

  @Get('assets/buyer-favorites.js')
  @Header('Content-Type', 'text/javascript; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  script() {
    return favoritesScript;
  }
}

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [BuyerFavoritesController, BuyerFavoritesPageController],
  providers: [BuyerFavoritesService],
})
export class BuyerFavoritesModule {}
