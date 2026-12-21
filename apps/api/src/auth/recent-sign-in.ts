import { ForbiddenException } from '@nestjs/common';
import type { AuthSession } from './auth.types';

// M2/M7 (ADR-0003): actions that change how a person signs in, who owns a company, or delete the account need a
// sign-in from the last 15 minutes. A stolen session left open on another device cannot do them.
export const RECENT_SIGN_IN_MS = 15 * 60_000;

export function requireRecentSignIn(auth: AuthSession, now = Date.now()) {
  if (now - new Date(auth.signedInAt).getTime() > RECENT_SIGN_IN_MS) {
    throw new ForbiddenException({ message: 'Sign in again', reauth: true, statusCode: 403 });
  }
}
