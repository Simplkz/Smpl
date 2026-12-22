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
import { PasskeyController } from './passkey.controller';
import { PasskeyService } from './passkey.service';
import { AccountController, AccountService } from './account';

@Module({
  imports: [DatabaseModule],
  controllers: [AuthController, PasskeyController, AccountController],
  providers: [AuthGuard, AuthRateLimit, AuthService, PasswordHasher, VerificationMail, ModeratorMfa, ModeratorAudit, PasskeyService, AccountService],
  exports: [AuthGuard, AuthRateLimit, AuthService, ModeratorMfa, ModeratorAudit, VerificationMail],
})
export class AuthModule {}
