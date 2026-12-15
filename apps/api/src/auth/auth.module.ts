import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database';
import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { AuthRateLimit } from './auth-rate-limit';
import { AuthService } from './auth.service';
import { PasswordHasher } from './password-hasher';
import { VerificationMail } from './verification-mail';
import { ModeratorMfa } from './moderator-mfa';
import { ModeratorAudit } from './moderator-audit';

@Module({
  imports: [DatabaseModule],
  controllers: [AuthController],
  providers: [AuthGuard, AuthRateLimit, AuthService, PasswordHasher, VerificationMail, ModeratorMfa, ModeratorAudit],
  exports: [AuthGuard, AuthRateLimit, AuthService, ModeratorMfa, ModeratorAudit],
})
export class AuthModule {}
