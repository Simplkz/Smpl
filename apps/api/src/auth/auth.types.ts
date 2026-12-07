export interface AuthUser {
  id: string;
  email: string;
}

export interface AuthSession {
  userId: string;
  email: string;
  token: string;
}

export interface AuthRequest {
  headers: { cookie?: string };
  ip?: string;
  socket?: { remoteAddress?: string };
  auth?: AuthSession;
}

export interface AuthenticatedRequest extends AuthRequest {
  auth: AuthSession;
}
