import { BadRequestException } from '@nestjs/common';
import { domainToASCII } from 'node:url';

export function readEmail(value: unknown): string {
  if (typeof value !== 'string' || value.length > 254) {
    throw new BadRequestException('Enter a valid email address');
  }

  const email = value.trim().toLowerCase();
  const separator = email.lastIndexOf('@');
  const local = separator < 0 ? '' : email.slice(0, separator);
  const domain = separator < 0 ? '' : domainToASCII(email.slice(separator + 1));
  const validDomain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  if (
    local.length > 64 || !/^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+$/.test(local)
    || local.startsWith('.') || local.endsWith('.') || local.includes('..')
    || !validDomain.test(domain) || local.length + domain.length + 1 > 254
  ) {
    throw new BadRequestException('Enter a valid email address');
  }

  return `${local}@${domain}`;
}

export function readPassword(value: unknown): string {
  if (typeof value === 'string' && value.length <= 256 && Buffer.from(value).toString() === value) {
    const characters = [...value].length;
    if (characters >= 12 && characters <= 128) {
      return value;
    }
  }

  throw new BadRequestException('Password must have between 12 and 128 characters');
}

export function requestBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('A JSON object is required');
  }
  return value as Record<string, unknown>;
}
