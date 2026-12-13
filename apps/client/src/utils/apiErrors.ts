import { isAuthErrorCode, type AuthErrorCode } from '@atelier/shared';
import type { Translations } from '../locales';

const isJsonType = (contentType: string | null | undefined) => /\bjson\b/i.test(contentType ?? '');

/**
 * True when a reply to an /api call clearly did not come from a Lumina server: a static host's 404 page,
 * or its single-page fallback answering with the app's HTML. A Lumina server always answers /api in JSON.
 */
export function isForeignApiReply(status: number, contentType: string | null | undefined): boolean {
  if (status === 404) return true;
  return status >= 200 && status < 300 && !isJsonType(contentType);
}

/** The server's machine-readable error code, when the reply carries a known one. */
export function apiErrorCode(body: unknown): AuthErrorCode | undefined {
  const code = body && typeof body === 'object' ? (body as { code?: unknown }).code : undefined;
  return isAuthErrorCode(code) ? code : undefined;
}

/**
 * Error text for a failed API request: the translation of the server's error code when there is one,
 * else the server's own message, else a localized one.
 */
export function apiErrorMessage(text: Translations['server'], status: number, body: unknown): string {
  const code = apiErrorCode(body);
  const translated = code ? text.authErrors?.[code] : undefined;
  if (translated) return translated;
  const data = body && typeof body === 'object' ? (body as { error?: unknown; message?: unknown }) : {};
  const serverMessage = [data.error, data.message].find((v): v is string => typeof v === 'string' && v.trim().length > 0);
  if (serverMessage) return serverMessage;
  return status === 404 ? text.apiNotFound : text.apiRequestFailed.replace('{status}', String(status));
}
