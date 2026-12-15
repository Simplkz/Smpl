import {
  ConflictException, Controller, ForbiddenException, Get, Header, HttpCode, Injectable, Module,
  NotFoundException, Param, ParseUUIDPipe, Post, Query, Req, StreamableFile, UseGuards,
} from '@nestjs/common';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { Database, DatabaseModule } from '../database';
import { readDocumentLanguage, type DocumentLanguage } from '../document-language';
import { renderWaybill, type WaybillSnapshot } from './waybill-pdf';

@Injectable()
class WaybillsService {
  constructor(private readonly database: Database) {}

  async issue(userId: string, companyId: string, orderId: string) {
    const { number, issuedAt } = await this.snapshot(userId, companyId, orderId, true);
    return { number, issuedAt };
  }

  async download(userId: string, companyId: string, orderId: string, language: DocumentLanguage) {
    const document = await this.snapshot(userId, companyId, orderId, false);
    return new StreamableFile(await renderWaybill(document, language), {
      type: 'application/pdf', disposition: 'attachment; filename="' + document.number + '.pdf"',
    });
  }

  private async snapshot(userId: string, companyId: string, orderId: string, issue: boolean) {
    try {
      return await this.database.withCompanyContext(userId, companyId, async (client) => {
        const statement = issue
          ? 'SELECT public.issue_order_waybill($1) AS document'
          : 'SELECT public.read_order_waybill($1) AS document';
        const { rows: [{ document }] } = await client.query<{ document: WaybillSnapshot | null }>(statement, [orderId]);
        if (!document) throw new NotFoundException('Накладная не найдена.');
        return document;
      });
    } catch (error) {
      if (typeof error === 'object' && error && 'code' in error) {
        switch (error.code) {
          case 'SM020':
          case 'SM022': throw new NotFoundException('Заказ не найден.');
          case 'SM021': throw new ForbiddenException('Формировать накладные может владелец компании.');
          case 'SM051': throw new ConflictException('Накладную можно сформировать только после отгрузки заказа.');
        }
      }
      throw error;
    }
  }
}

@Controller()
@UseGuards(AuthGuard)
class WaybillsController {
  constructor(private readonly waybills: WaybillsService) {}

  @Post('v1/companies/:companyId/orders/:id/waybill')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  issue(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.waybills.issue(request.auth.userId, companyId, id);
  }

  @Get('v1/companies/:companyId/orders/:id/waybill')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  downloadForSeller(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('id', ParseUUIDPipe) id: string, @Query('lang') language: unknown,
  ) {
    return this.waybills.download(request.auth.userId, companyId, id, readDocumentLanguage(language));
  }

  @Get('v1/buyer/orders/:id/waybill')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  downloadForBuyer(
    @Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Query('lang') language: unknown,
  ) {
    return this.waybills.download(request.auth.userId, '', id, readDocumentLanguage(language));
  }
}

@Module({ imports: [AuthModule, DatabaseModule], controllers: [WaybillsController], providers: [WaybillsService] })
export class WaybillsModule {}
