import {
  BadRequestException, Body, Controller, Get, Header, HttpCode, Module, Param,
  ParseUUIDPipe, Patch, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { ModeratorMfa } from '../auth/moderator-mfa';
import { ModeratorAudit } from '../auth/moderator-audit';
import { DatabaseModule } from '../database';
import { readPayment } from '../payment-input';
import { VerificationService } from './verification.service';

@Controller('v1/companies/:id')
@UseGuards(AuthGuard)
class CompanyVerificationController {
  constructor(private readonly verification: VerificationService) {}

  @Get('verification')
  @Header('Cache-Control', 'no-store')
  read(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.verification.read(request.auth.userId, id);
  }

  @Post('verification')
  @Header('Cache-Control', 'no-store')
  submit(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.verification.submit(request.auth.userId, id);
  }

  @Post('storefront/publish')
  @Header('Cache-Control', 'no-store')
  publish(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.verification.publish(request.auth.userId, id);
  }
}

@Controller('v1/moderation')
@UseGuards(AuthGuard)
class ModerationController {
  constructor(private readonly verification: VerificationService, private readonly mfa: ModeratorMfa,
    private readonly audit: ModeratorAudit) {}

  @Get('access')
  @Header('Cache-Control', 'no-store')
  access(@Req() request: AuthenticatedRequest) {
    return this.mfa.status(request.auth);
  }

  @Post('companies/:id/subscription-payments')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  verifySubscriptionPayment(
    @Req() request: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
  ) {
    return this.audit.recordFailure(request.auth.userId, 'subscription_payment', id,
      () => this.verification.verifySubscriptionPayment(request.auth, id, readPayment(body)));
  }

  @Get('company-verifications')
  @Header('Cache-Control', 'no-store')
  queue(@Req() request: AuthenticatedRequest, @Query('status') status: unknown = 'pending') {
    return this.audit.recordFailure(request.auth.userId, 'moderation_queue', null, () => {
      if (status !== 'pending' && status !== 'approved' && status !== 'rejected') {
        throw new BadRequestException('Invalid verification status');
      }
      return this.verification.queue(request.auth, status);
    });
  }

  @Patch('company-verifications/:id')
  @Header('Cache-Control', 'no-store')
  decide(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.audit.recordFailure(request.auth.userId, 'company_decision', id, () => {
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new BadRequestException('A JSON object is required');
      }
      const { decision, reason } = body as Record<string, unknown>;
      if (decision !== 'approved' && decision !== 'rejected') {
        throw new BadRequestException('Decision must be approved or rejected');
      }
      if (reason !== undefined && (typeof reason !== 'string' || [...reason].length > 1000 || reason.includes('\0'))) {
        throw new BadRequestException('Reason must contain at most 1000 characters');
      }
      const note = typeof reason === 'string' ? reason.trim() || null : null;
      if (decision === 'rejected' && note === null) throw new BadRequestException('A rejection reason is required');
      return this.verification.decide(request.auth, id, decision, note);
    });
  }
}

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [CompanyVerificationController, ModerationController],
  providers: [VerificationService],
})
export class VerificationModule {}
