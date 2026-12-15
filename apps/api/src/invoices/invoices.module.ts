import {
  ConflictException, Controller, ForbiddenException, Get, Header, HttpCode, Injectable, Module,
  NotFoundException, Param, ParseUUIDPipe, Post, Query, Req, StreamableFile, UseGuards,
} from '@nestjs/common';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { Database, DatabaseModule } from '../database';
import { readDocumentLanguage, type DocumentLanguage } from '../document-language';
import { renderInvoice, type InvoiceSnapshot } from './invoice-pdf';

@Injectable()
class InvoicesService {
  constructor(private readonly database: Database) {}

  async issue(userId: string, company: string, orderId: string) {
    const invoice = await this.invoice(userId, company, orderId, true);
    return { number: invoice.number, issuedAt: invoice.issuedAt };
  }

  async download(userId: string, company: string, orderId: string, language: DocumentLanguage) {
    const invoice = await this.invoice(userId, company, orderId, false);
    return new StreamableFile(await renderInvoice(invoice, language), {
      type: 'application/pdf', disposition: 'attachment; filename="' + invoice.number + '.pdf"',
    });
  }

  private async invoice(userId: string, company: string, orderId: string, issue: boolean) {
    try {
      return await this.database.withCompanyContext(userId, company, async (client) => {
        const statement = issue
          ? 'SELECT public.issue_order_invoice($1) AS data'
          : 'SELECT public.read_order_invoice($1) AS data';
        const { rows: [{ data }] } = await client.query<{ data: InvoiceSnapshot | null }>(statement, [orderId]);
        if (!data) throw new NotFoundException('Счёт не найден.');
        return data;
      });
    } catch (error) {
      if (typeof error === 'object' && error && 'code' in error) {
        switch (error.code) {
          case 'SM020':
          case 'SM022': throw new NotFoundException('Заказ не найден.');
          case 'SM021': throw new ForbiddenException('Выставлять счета может владелец компании.');
          case 'SM030': throw new ConflictException('Счёт можно выставить только по подтверждённому заказу.');
        }
      }
      throw error;
    }
  }
}

@Controller()
@UseGuards(AuthGuard)
class InvoicesController {
  constructor(private readonly invoices: InvoicesService) {}

  @Post('v1/companies/:companyId/orders/:id/invoice')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  issue(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) company: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.invoices.issue(request.auth.userId, company, id);
  }

  @Get('v1/companies/:companyId/orders/:id/invoice')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  downloadForSeller(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) company: string,
    @Param('id', ParseUUIDPipe) id: string, @Query('lang') language: unknown,
  ) {
    return this.invoices.download(request.auth.userId, company, id, readDocumentLanguage(language));
  }

  @Get('v1/buyer/orders/:id/invoice')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  downloadForBuyer(
    @Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Query('lang') language: unknown,
  ) {
    return this.invoices.download(request.auth.userId, '', id, readDocumentLanguage(language));
  }
}

@Module({ imports: [AuthModule, DatabaseModule], controllers: [InvoicesController], providers: [InvoicesService] })
export class InvoicesModule {}
