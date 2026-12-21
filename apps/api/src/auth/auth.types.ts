export interface AuthUser {
  id: string;
  email: string;
}

export interface AuthSession {
  userId: string;
  email: string;
  token: string;
  /** The public id of the session (the token hash stays secret). */
  sessionId: string;
  /** When this session was signed in (kept when a moderator session is rotated). */
  signedInAt: Date;
}

export interface AuthRequest {
  headers: { cookie?: string; 'user-agent'?: string };
  ip?: string;
  socket?: { remoteAddress?: string };
  auth?: AuthSession;
}

export interface AuthenticatedRequest extends AuthRequest {
  auth: AuthSession;
}

export type SessionMethod = 'password' | 'passkey' | 'email_link' | 'password_reset';
