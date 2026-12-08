import {
  Body, Controller, Get, Header, Module, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database';
import { readProduct, readProductChanges, readProductStatus } from './product-input';
import { ProductsService } from './products.service';

@Controller('v1/companies/:companyId/products')
@UseGuards(AuthGuard)
class ProductsController {
  constructor(private readonly products: ProductsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) companyId: string,
    @Query('status') status: unknown = 'active',
    @Query('before', new ParseUUIDPipe({ optional: true })) before?: string,
  ) {
    return this.products.list(request.auth.userId, companyId, readProductStatus(status), before ?? null);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  get(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.products.get(request.auth.userId, companyId, id);
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  create(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) companyId: string, @Body() body: unknown,
  ) {
    return this.products.create(request.auth.userId, companyId, readProduct(body));
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  update(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown,
  ) {
    return this.products.update(request.auth.userId, companyId, id, readProductChanges(body));
  }
}

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [ProductsController],
  providers: [ProductsService],
})
export class ProductsModule {}
