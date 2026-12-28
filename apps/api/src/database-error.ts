import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, NotFoundException } from '@nestjs/common';

const known = ['Offer not found', 'Selection not found', 'Company not found', 'Report not found', 'Allocation not found', 'Transfer not found',
  'Invitation not found', 'Member not found', 'Signal not found', 'Appeal not found', 'Review not found', 'Consent not found', 'Contact not found',
  'Disclosure not found', 'Question not found', 'Plan not found', 'Message not found', 'Research not found', 'Version not found',
  'Location not found', 'Template not found', 'Listing not found', 'Group not found', 'Client not found', 'Price list not found', 'Import not found', 'Document not found', 'Purchase not found', 'Approval not found', 'Decision not found'];

/** Errors raised by the database functions, as HTTP answers. Nothing else about the database reaches a person. */
export function databaseError(error: unknown): never {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  const message = typeof error === 'object' && error !== null && 'message' in error ? String(error.message) : '';
  const detail = typeof error === 'object' && error !== null && 'detail' in error ? error.detail : undefined;
  if (code === 'SM140') {
    throw new BadRequestException({ message: 'Invalid field', field: message, ...(typeof detail === 'string' && detail ? { reason: detail } : {}), statusCode: 400 });
  }
  if (code === 'SM141') throw new ConflictException(message);
  if (code === 'SM142') throw new NotFoundException(known.includes(message) ? message : 'Request not found');
  if (code === 'SM143') throw new ConflictException('The company is not a buyer');
  if (code === 'SM144') throw new ForbiddenException('Требуется двухфакторная аутентификация модератора.');
  if (code === 'SM145') throw new ConflictException('The company is not a supplier');
  if (code === 'SM146') throw new ConflictException('This company cannot be invited');
  if (code === 'SM147') throw new ConflictException(message);
  if (code === 'SM148') throw new ForbiddenException(message);
  if (code === 'SM149') throw new ForbiddenException(message);
  // D5: a daily quota on RFQ writes (migration 059). The body names the quota, never the counts of other companies.
  if (code === 'SM150') throw new HttpException({ message: message === 'plan' ? 'Free plan limit reached' : 'Daily limit reached', quota: message, statusCode: 429 }, HttpStatus.TOO_MANY_REQUESTS);
  // TAP-051: the text changed between showing and sending, so it has to be read again.
  if (code === 'SM151') throw new ConflictException({ message: 'LEGAL_VERSION_CHANGED', kind: message, statusCode: 409 });
  // TAP-051: a confirmed phone, a second factor or a consent comes first.
  if (code === 'SM152') throw new ForbiddenException({ message, statusCode: 403 });
  // CR-003: the company has not connected this service, or nobody gave the person a role in it.
  if (code === 'SM153') throw new ForbiddenException({ message, service: detail, statusCode: 403 });
  if (code === 'SM154') throw new ConflictException({ message: 'REQUEST_REVISION_CHANGED', statusCode: 409 });
  throw error;
}
