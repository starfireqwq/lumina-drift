import { ServerRole } from './models';

export interface UserPayload {
  id: string;
  username: string;
  displayName: string;
  serverRole: ServerRole;
  avatarUrl?: string | null;
}

export interface RegisterDto {
  username: string;
  password: string;
  displayName: string;
  serverRole?: ServerRole; // Optional: allows first setup or admin creation
}

export interface LoginDto {
  username: string;
  password: string;
}

export interface AuthResponse {
  token: string;
  user: UserPayload;
}

/**
 * Machine-readable reasons for a failed sign-in, registration or profile request.
 * The server sends `{ error, code }`: `error` stays a readable (zh-TW) sentence for older clients,
 * and clients translate `code` into the user's language.
 */
export const AUTH_ERROR_CODES = [
  'AUTH_CREDENTIALS_REQUIRED',
  'AUTH_PASSWORD_TOO_SHORT',
  'AUTH_USERNAME_TAKEN',
  'AUTH_INVALID_CREDENTIALS',
  'AUTH_ACCOUNT_DISABLED',
  'AUTH_SESSION_EXPIRED',
  'AUTH_ACCOUNT_UNAVAILABLE',
  'AUTH_USER_NOT_FOUND',
  'AUTH_DISPLAY_NAME_INVALID',
  'AUTH_AVATAR_TOO_LARGE',
  'AUTH_AVATAR_INVALID',
  'RATE_LIMITED',
] as const;

export type AuthErrorCode = (typeof AUTH_ERROR_CODES)[number];

export function isAuthErrorCode(value: unknown): value is AuthErrorCode {
  return typeof value === 'string' && (AUTH_ERROR_CODES as readonly string[]).includes(value);
}
