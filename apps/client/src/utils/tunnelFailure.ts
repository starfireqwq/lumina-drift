/** Why the desktop app could not open a Cloudflare tunnel (see launchCloudflareTunnel in electron/main.ts) */
export type TunnelFailureReason = 'server' | 'missing' | 'blocked' | 'exited' | 'timeout' | 'rateLimited';

export interface TunnelStartResult {
  success: boolean;
  url?: string;
  error?: string;
  reason?: TunnelFailureReason;
}

interface TunnelFailureTexts {
  tunnelStartFailed: string;
  tunnelFailServer: string;
  tunnelFailMissing: string;
  tunnelFailBlocked: string;
  tunnelFailExited: string;
  tunnelFailTimeout: string;
  tunnelFailRateLimited: string;
}

const KEYS: Record<TunnelFailureReason, keyof TunnelFailureTexts> = {
  server: 'tunnelFailServer',
  missing: 'tunnelFailMissing',
  blocked: 'tunnelFailBlocked',
  exited: 'tunnelFailExited',
  timeout: 'tunnelFailTimeout',
  rateLimited: 'tunnelFailRateLimited',
};

/** The message for a failed start: the reason when the app knows it, plus cloudflared's own error line */
export function tunnelFailureMessage(texts: TunnelFailureTexts, result?: Pick<TunnelStartResult, 'reason' | 'error'>): string {
  const text = result?.reason ? texts[KEYS[result.reason]] : texts.tunnelStartFailed;
  const detail = result?.reason === 'exited' || result?.reason === 'blocked' ? result.error?.trim() : '';
  return detail ? `${text}（${detail}）` : text;
}
