import { isIP } from 'node:net';

export type CorsAllowlist = { isWildcard: boolean; origins: Set<string> };

export function parseCorsAllowlist(raw: string): CorsAllowlist {
  const origins = new Set(raw.split(',').map((origin) => origin.trim()).filter(Boolean));
  const isWildcard = origins.delete('*');
  return { isWildcard, origins };
}

export function isTrustedLocalOrAppOrigin(origin: string): boolean {
  if (origin === 'https://appassets.androidplatform.net' || origin === 'capacitor://localhost') return true;
  if (origin !== origin.trim()) return false;
  const match = /^https?:\/\/(\[::1\]|[a-z0-9.-]+)(?::\d+)?$/i.exec(origin);
  if (!match) return false;
  try {
    new URL(origin);
  } catch {
    return false;
  }

  const host = match[1].toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return true;
  if (isIP(host) !== 4) return false;
  const [first, second] = host.split('.').map(Number);
  return first === 10 || (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) || (first === 100 && second >= 64 && second <= 127);
}

export function corsOptionsForOrigin(
  origin: string | undefined,
  allowlist: CorsAllowlist,
): { origin: string | false; credentials: boolean } {
  if (!origin) return { origin: false, credentials: false };
  if ((!allowlist.isWildcard && allowlist.origins.has(origin)) || isTrustedLocalOrAppOrigin(origin)) {
    return { origin, credentials: true };
  }
  return { origin: allowlist.isWildcard ? '*' : false, credentials: false };
}
