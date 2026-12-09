import { BadRequestException } from '@nestjs/common';
import { readCategorySlug } from './product-categories';
import type { ProductChanges, ProductInput, ProductStatus } from './products.service';

function readText(value: unknown, field: string, max: number, required: boolean) {
  if (typeof value !== 'string' || value.includes('\0') || Buffer.from(value).toString() !== value) {
    throw new BadRequestException(field + ' must be text');
  }
  const text = value.trim();
  if ((required && !text) || [...text].length > max) {
    throw new BadRequestException(field + ' has an invalid length');
  }
  return text;
}

function readSku(value: unknown) {
  const sku = readText(value, 'SKU', 64, true);
  if (!/^[a-z0-9][a-z0-9._/-]{0,63}$/i.test(sku)) {
    throw new BadRequestException('SKU must use Latin letters, digits, dots, underscores, slashes or hyphens');
  }
  return sku.toUpperCase();
}

function readPrice(value: unknown) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,13})$/.test(value)) {
    throw new BadRequestException('priceMinor must be a non-negative integer string in tiyn');
  }
  return value;
}

export function readPriceInTiyn(value: unknown) {
  const decimal = typeof value === 'string' && /^(\d{1,12})(?:[.,](\d{1,2}))?$/.exec(value.trim());
  if (!decimal) throw new BadRequestException('Цена должна быть в тенге с точностью до двух знаков.');
  return String(BigInt(decimal[1]) * 100n + BigInt((decimal[2] ?? '').padEnd(2, '0')));
}

function readStock(value: unknown) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 2147483647) {
    throw new BadRequestException('Stock must be a non-negative integer within range');
  }
  return value;
}

export function readProductStatus(value: unknown): ProductStatus {
  if (value !== 'active' && value !== 'archived') throw new BadRequestException('Invalid product status');
  return value;
}

function readFields(value: unknown, fields: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('A JSON object is required');
  }
  const data = value as Record<string, unknown>;
  const keys = Object.keys(data);
  if (!keys.length || keys.some((key) => !fields.includes(key))) {
    throw new BadRequestException('Provide supported product fields');
  }
  return data;
}

const identity = ['sku', 'name', 'description', 'priceMinor', 'stock', 'categorySlug'];

function readProductCategory(data: Record<string, unknown>) {
  if (!Object.hasOwn(data, 'categorySlug')) return undefined;
  return data.categorySlug === null ? null : readCategorySlug(data.categorySlug);
}

export function readProduct(value: unknown): ProductInput {
  const data = readFields(value, identity);
  return {
    sku: readSku(data.sku),
    name: readText(data.name, 'Name', 250, true),
    description: Object.hasOwn(data, 'description') ? readText(data.description, 'Description', 5000, false) : undefined,
    priceMinor: readPrice(data.priceMinor),
    stock: readStock(data.stock),
    categorySlug: readProductCategory(data),
  };
}

export function readProductChanges(value: unknown): ProductChanges {
  const data = readFields(value, [...identity, 'status']);
  return {
    sku: Object.hasOwn(data, 'sku') ? readSku(data.sku) : undefined,
    name: Object.hasOwn(data, 'name') ? readText(data.name, 'Name', 250, true) : undefined,
    description: Object.hasOwn(data, 'description') ? readText(data.description, 'Description', 5000, false) : undefined,
    priceMinor: Object.hasOwn(data, 'priceMinor') ? readPrice(data.priceMinor) : undefined,
    stock: Object.hasOwn(data, 'stock') ? readStock(data.stock) : undefined,
    categorySlug: readProductCategory(data),
    status: Object.hasOwn(data, 'status') ? readProductStatus(data.status) : undefined,
  };
}
