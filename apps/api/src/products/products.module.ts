import {
  BadRequestException, Body, ConflictException, Controller, Delete, Get, Header, HttpCode, Module, Param, ParseUUIDPipe,
  Patch, Post, Put, Query, Req, StreamableFile, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database';
import { RequestContentType } from '../request-origin.guard';
import { parseImport } from './import-workbook';
import { readProduct, readProductChanges, readProductStatus } from './product-input';
import { maxPhotoBytes, normalizeProductPhoto } from './product-photo';
import { ProductsService } from './products.service';

@Controller('v1/companies/:companyId/products')
@UseGuards(AuthGuard)
class ProductsController {
  constructor(private readonly products: ProductsService) {}

  @Post('import/preview')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async preview(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) companyId: string, @Body() body: unknown,
  ) {
    const userId = request.auth.userId;
    await this.products.assertOwner(userId, companyId);
    const { file } = this.importBody(body);
    const { digest, rows } = await parseImport(file);
    const skus = rows.flatMap((row) => 'product' in row ? [row.product.sku] : []);
    const existing = await this.products.existingSkus(userId, companyId, skus);
    return {
      digest,
      rows: rows.map((row) => 'product' in row
        ? { ...row, action: existing.has(row.product.sku) ? 'skip' : 'create' }
        : { ...row, action: 'error' }),
    };
  }

  @Post('import/commit')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async commit(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) companyId: string, @Body() body: unknown,
  ) {
    const userId = request.auth.userId;
    await this.products.assertOwner(userId, companyId);
    const { file, digest } = this.importBody(body);
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) {
      throw new BadRequestException('Сначала проверьте файл в предпросмотре.');
    }
    const result = await parseImport(file);
    if (result.digest !== digest) throw new ConflictException('Файл изменился. Повторите предпросмотр.');
    const products = result.rows.flatMap((row) => 'product' in row ? [row.product] : []);
    if (products.length !== result.rows.length) {
      throw new BadRequestException('Исправьте ошибки в файле перед сохранением.');
    }
    return this.products.importNewProducts(userId, companyId, products);
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  list(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) companyId: string,
    @Query('status') status: unknown = 'active',
    @Query('before', new ParseUUIDPipe({ optional: true })) before?: string,
  ) {
    return this.products.list(request.auth.userId, companyId, readProductStatus(status), before ?? null);
  }

  @Get('export.csv')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  async exportCatalog(@Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) companyId: string) {
    const bytes = await this.products.exportCatalog(request.auth.userId, companyId);
    return new StreamableFile(bytes, { type: 'text/csv; charset=utf-8', disposition: 'attachment; filename="products.csv"' });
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

  @Get(':id/photo')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Cross-Origin-Resource-Policy', 'same-origin')
  async photo(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const bytes = await this.products.readPhoto(request.auth.userId, companyId, id);
    return new StreamableFile(bytes, { type: 'image/jpeg' });
  }

  @Put(':id/photo')
  @RequestContentType('multipart/form-data')
  @UseInterceptors(FileInterceptor('photo', { limits: { fileSize: maxPhotoBytes + 1, files: 1, fields: 0 } }))
  @Header('Cache-Control', 'no-store')
  async uploadPhoto(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file?: { buffer: Buffer },
  ) {
    const userId = request.auth.userId;
    await this.products.assertOwner(userId, companyId);
    const photo = await normalizeProductPhoto(file?.buffer);
    return this.products.writePhoto(userId, companyId, id, photo);
  }

  @Delete(':id/photo')
  @Header('Cache-Control', 'no-store')
  removePhoto(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.products.writePhoto(request.auth.userId, companyId, id, null);
  }

  // Gallery (045): up to 8 photos per product. The first upload becomes the main photo.
  @Post(':id/photos')
  @HttpCode(200)
  @RequestContentType('multipart/form-data')
  @UseInterceptors(FileInterceptor('photo', { limits: { fileSize: maxPhotoBytes + 1, files: 1, fields: 0 } }))
  @Header('Cache-Control', 'no-store')
  async addPhoto(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file?: { buffer: Buffer },
  ) {
    const userId = request.auth.userId;
    await this.products.assertOwner(userId, companyId);
    const photo = await normalizeProductPhoto(file?.buffer);
    return this.products.addPhoto(userId, companyId, id, photo);
  }

  @Get(':id/photos/:photoId')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Cross-Origin-Resource-Policy', 'same-origin')
  async galleryPhoto(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('id', ParseUUIDPipe) id: string, @Param('photoId', ParseUUIDPipe) photoId: string,
  ) {
    const bytes = await this.products.readGalleryPhoto(request.auth.userId, companyId, id, photoId);
    return new StreamableFile(bytes, { type: 'image/jpeg' });
  }

  @Delete(':id/photos/:photoId')
  @Header('Cache-Control', 'no-store')
  removeGalleryPhoto(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('id', ParseUUIDPipe) id: string, @Param('photoId', ParseUUIDPipe) photoId: string,
  ) {
    return this.products.removeGalleryPhoto(request.auth.userId, companyId, id, photoId);
  }

  @Post(':id/photos/:photoId/main')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  makeMainPhoto(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('id', ParseUUIDPipe) id: string, @Param('photoId', ParseUUIDPipe) photoId: string,
  ) {
    return this.products.makeMainPhoto(request.auth.userId, companyId, id, photoId);
  }

  private importBody(body: unknown) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('Ожидается файл XLSX.');
    }
    return body as { file?: unknown; digest?: unknown };
  }
}

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [ProductsController],
  providers: [ProductsService],
})
export class ProductsModule {}
