/**
 * P2P 無伺服器連線設定與 NAT 穿透診斷（v1.5.7 Phase 2.5.2 & 2.5.4）
 *
 * - 內建多組公共 STUN 伺服器（Google + Cloudflare）加速 Trickle ICE 穿透
 * - 支援於設定頁自填免費輕量信令伺服器網址（Cloudflare Worker / 自架 WS）
 * - 支援於設定頁自填 TURN 伺服器（如 Cloudflare Calls / Metered TURN 免費額度）
 * - 提供嚴格對稱 NAT 診斷工具，引導行動網路用戶切換 Wi-Fi、交換房主或啟用 TURN
 */

export interface P2PTurnServerConfig {
  urls: string;
  username?: string;
  credential?: string;
}

export interface P2PNetworkSettings {
  /** 可選：免費輕量信令伺服器網址（僅傳遞數 KB SDP/ICE 握手，零畫布流量） */
  signalingUrl: string;
  /** 可選：自訂 TURN 伺服器清單 */
  turnServers: P2PTurnServerConfig[];
  /** 啟用 Trickle ICE（預設開啟，大幅縮短握手等待時間） */
  trickleIce: boolean;
}

export type NatDiagnosisCode =
  | 'ok'
  | 'symmetric_nat_no_turn'
  | 'turn_auth_or_unreachable'
  | 'signaling_unreachable'
  /** The service answers, but nobody holds this room code (or the room is full) */
  | 'signaling_room_missing'
  | 'ice_timeout';

export interface NatDiagnosisResult {
  code: NatDiagnosisCode;
  hasTurnConfigured: boolean;
  localCandidateTypes: string[];
  remoteCandidateTypes: string[];
}

export const DEFAULT_PUBLIC_STUN_URLS: readonly string[] = [
  'stun:stun.cloudflare.com:3478',
  'stun:stun.miwifi.com:3478',
  'stun:stun.qq.com:3478',
  'stun:stun.l.google.com:19302',
  'stun:stun1.l.google.com:19302',
];

function parseSignalingUrlList(raw: string | undefined | null): string[] {
  if (!raw) return [];
  return raw
    .split(/[\s,]+/)
    .map((u) => u.trim())
    .filter((u) => /^(?:https?|wss?):\/\//i.test(u));
}

/**
 * 官方內建的免費信令節點（infra/p2p-signaling-worker）。所有版本（桌機、Android、網頁）都會帶上，
 * 讓房主一鍵用 6 碼開房，不必再交換長長的邀請碼／應答碼。
 */
export const OFFICIAL_SIGNALING_URL = 'https://lumina-p2p-signaling.lumina-drift.workers.dev';

/**
 * 內建信令節點清單（支援逗號分隔多節點備援）。建置時若注入 VITE_DEFAULT_P2P_SIGNALING_URL，
 * 以它取代官方節點（自架分支用）；否則使用 OFFICIAL_SIGNALING_URL。
 */
export const DEFAULT_BUILT_IN_SIGNALING_URLS: readonly string[] = (() => {
  try {
    const envVal = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env
      ?.VITE_DEFAULT_P2P_SIGNALING_URL;
    const fromEnv = parseSignalingUrlList(envVal);
    if (fromEnv.length > 0) return fromEnv;
  } catch {
    // fall through to the official node
  }
  return parseSignalingUrlList(OFFICIAL_SIGNALING_URL);
})();

export function getEffectiveSignalingUrls(override?: string): string[] {
  const custom = parseSignalingUrlList(override !== undefined ? override : getP2PNetworkSettings().signalingUrl);
  if (custom.length > 0) return custom;
  return [...DEFAULT_BUILT_IN_SIGNALING_URLS];
}

export function getEffectiveSignalingUrl(override?: string): string {
  return getEffectiveSignalingUrls(override)[0] ?? '';
}

export function hasBuiltInSignalingUrl(): boolean {
  return DEFAULT_BUILT_IN_SIGNALING_URLS.length > 0;
}

/** The room panel starts on the invite code way: this network cannot reach the room code service, or the painter chose it */
let invitePreferred = false;
export const prefersInviteCode = () => invitePreferred;
export const setPrefersInviteCode = (blocked: boolean) => { invitePreferred = blocked; };

const STORAGE_KEY = 'atelier_p2p_network_settings_v1';

const DEFAULT_SETTINGS: P2PNetworkSettings = {
  signalingUrl: '',
  turnServers: [],
  trickleIce: true,
};

let cachedSettings: P2PNetworkSettings | null = null;
const listeners = new Set<() => void>();

function normalizeTurnList(raw: unknown): P2PTurnServerConfig[] {
  if (!Array.isArray(raw)) return [];
  const out: P2PTurnServerConfig[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const urls = typeof (item as any).urls === 'string' ? (item as any).urls.trim() : '';
    if (!urls) continue;
    const username = typeof (item as any).username === 'string' ? (item as any).username.trim() : '';
    const credential = typeof (item as any).credential === 'string' ? (item as any).credential.trim() : '';
    out.push({
      urls,
      ...(username ? { username } : {}),
      ...(credential ? { credential } : {}),
    });
  }
  return out;
}

function readFromStorage(): P2PNetworkSettings {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_SETTINGS, turnServers: [] };
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS, turnServers: [] };
    const parsed = JSON.parse(raw);
    return {
      signalingUrl: typeof parsed?.signalingUrl === 'string' ? parsed.signalingUrl.trim() : '',
      turnServers: normalizeTurnList(parsed?.turnServers),
      trickleIce: parsed?.trickleIce !== false,
    };
  } catch {
    return { ...DEFAULT_SETTINGS, turnServers: [] };
  }
}

export function getP2PNetworkSettings(): P2PNetworkSettings {
  if (!cachedSettings) {
    cachedSettings = readFromStorage();
  }
  return cachedSettings;
}

export function setP2PNetworkSettings(patch: Partial<P2PNetworkSettings>): P2PNetworkSettings {
  const prev = getP2PNetworkSettings();
  const next: P2PNetworkSettings = {
    signalingUrl:
      typeof patch.signalingUrl === 'string' ? patch.signalingUrl.trim() : prev.signalingUrl,
    turnServers:
      patch.turnServers !== undefined ? normalizeTurnList(patch.turnServers) : prev.turnServers,
    trickleIce: typeof patch.trickleIce === 'boolean' ? patch.trickleIce : prev.trickleIce,
  };
  cachedSettings = next;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore quota / private mode errors
  }
  for (const cb of listeners) cb();
  return next;
}

export function subscribeP2PNetworkSettings(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/**
 * 組合 WebRTC RTCConfiguration（公共 STUN + 使用者自填 TURN）
 */
export function buildRtcConfiguration(
  override?: Partial<P2PNetworkSettings>
): RTCConfiguration {
  const settings = {
    ...getP2PNetworkSettings(),
    ...(override ?? {}),
  };
  const iceServers: RTCIceServer[] = DEFAULT_PUBLIC_STUN_URLS.map((urls) => ({ urls }));
  for (const turn of settings.turnServers) {
    if (!turn.urls) continue;
    const urls = turn.urls
      .split(/[\s,]+/)
      .map((u) => u.trim())
      .filter(Boolean);
    if (urls.length === 0) continue;
    iceServers.push({
      urls: urls.length === 1 ? urls[0] : urls,
      ...(turn.username ? { username: turn.username } : {}),
      ...(turn.credential ? { credential: turn.credential } : {}),
    });
  }
  return {
    iceServers,
    iceCandidatePoolSize: 4,
  };
}

/**
 * 解析單一 ICE Candidate 字串中的類型（host / srflx / prflx / relay）
 */
export function extractIceCandidateType(candidateStr: string | null | undefined): string | null {
  if (!candidateStr) return null;
  const match = /\btyp\s+(host|srflx|prflx|relay)\b/i.exec(candidateStr);
  return match ? match[1].toLowerCase() : null;
}

/**
 * 診斷 ICE 連線失敗原因（特別針對行動網路常見的嚴格對稱 NAT）
 */
export function diagnoseNatFailure(input: {
  iceConnectionState: string;
  localCandidateTypes: string[];
  remoteCandidateTypes: string[];
  hasTurnConfigured: boolean;
  signalingFailed?: boolean;
  roomMissing?: boolean;
}): NatDiagnosisResult {
  const localTypes = Array.from(new Set(input.localCandidateTypes));
  const remoteTypes = Array.from(new Set(input.remoteCandidateTypes));

  if (input.signalingFailed) {
    return {
      code: input.roomMissing ? 'signaling_room_missing' : 'signaling_unreachable',
      hasTurnConfigured: input.hasTurnConfigured,
      localCandidateTypes: localTypes,
      remoteCandidateTypes: remoteTypes,
    };
  }

  if (input.iceConnectionState === 'connected' || input.iceConnectionState === 'completed') {
    return {
      code: 'ok',
      hasTurnConfigured: input.hasTurnConfigured,
      localCandidateTypes: localTypes,
      remoteCandidateTypes: remoteTypes,
    };
  }

  const hasRelay = localTypes.includes('relay') || remoteTypes.includes('relay');
  const hasSrflx = localTypes.includes('srflx') || remoteTypes.includes('srflx');

  if (input.hasTurnConfigured && !hasRelay) {
    return {
      code: 'turn_auth_or_unreachable',
      hasTurnConfigured: true,
      localCandidateTypes: localTypes,
      remoteCandidateTypes: remoteTypes,
    };
  }

  if (!input.hasTurnConfigured && (input.iceConnectionState === 'failed' || hasSrflx || localTypes.length > 0)) {
    return {
      code: 'symmetric_nat_no_turn',
      hasTurnConfigured: false,
      localCandidateTypes: localTypes,
      remoteCandidateTypes: remoteTypes,
    };
  }

  return {
    code: 'ice_timeout',
    hasTurnConfigured: input.hasTurnConfigured,
    localCandidateTypes: localTypes,
    remoteCandidateTypes: remoteTypes,
  };
}
