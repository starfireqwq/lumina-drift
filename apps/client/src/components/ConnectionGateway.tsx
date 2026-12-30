import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  Check, ChevronDown, ChevronRight, Cloud, Copy, DoorOpen, Eye, EyeOff, Folder, FolderOpen, Globe, Lock, LogIn, Network, Palette, Plus, QrCode as QrIcon, RefreshCw, Search, X,
} from 'lucide-react';
import { useSocket } from '../context/SocketContext';
import { getP2PNetworkSettings } from '../engine/p2p/p2pSettings';
import { tunnelLobbyPublisher } from '../services/tunnelLobbyPublisher';
import { RoomSettingsFields, roomSettings } from './RoomAccessModal';
import type { CanvasModel, RoomVisibility, RoomDefaultGuestRole } from '@atelier/shared';
import { ApiService } from '../services/api';
import { GalleryStacksSection } from './GalleryStacksSection';
import { applyGalleryCanvasChange, type GalleryCanvasChange } from '../services/galleryContextMenu';
import { CloudSyncPanel } from './cloudSync/CloudSyncPanel';
import { OfflineSessionStore } from '../services/offlineStore';
import { CanvasSizeNote, WebAppHomeCards } from './WebAppNotes';
import { isFixedWebApp } from '../utils/webApp';
import { parseP2PShareParams } from '../engine/p2p/p2pSignalingClient';
import { useAuth } from '../context/AuthContext';
import { PRESETS, getPresetLabel } from './ResizeCanvasModal';
import { formatLocalArtistDisplayName, isDefaultLocalArtistName, isLocalArtistUser } from '../utils/roomJoinGuard';
import { useI18n } from '../context/I18nContext';
import { useCloudflareTunnel } from '../context/useCloudflareTunnel';
import {
  buildRoomShareUrl,
  getWebPortalUrl,
  isLoopbackServer,
  parseServerLink,
  publicServerOrigin,
  resolveServerTargetOrigin,
  WEB_PORTAL_EVENT,
} from '../utils/serverLinks';
import { isForeignApiReply } from '../utils/apiErrors';
import { RESIZE_MAX, RESIZE_MIN } from '../utils/canvasResize';
import { forgetRecentVisit, lastVisitOn, loadRecentVisits, normalizeServer, type RecentVisit } from '../utils/recentVisits';
import { accountBridgeAvailable, clearPrimaryAccount, getPrimaryAccount, PRIMARY_ACCOUNT_EVENT } from '../services/accountBridge';
import { useWindowFullscreen } from '../services/windowFullscreen';
import { PrimaryAccountDialog } from './PrimaryAccountDialog';
import { OverlayPresence } from './OverlayPresence';
import { tunnelFailureMessage } from '../utils/tunnelFailure';
const ConnectGuideModal = React.lazy(() => import('./ConnectGuideModal'));
const PublicRoomsLobbyModal = React.lazy(() => import('./PublicRoomsLobbyModal').then(m => ({ default: m.PublicRoomsLobbyModal })));
const P2PRoomPanel = React.lazy(() => import('./P2PRoomPanel').then((m) => ({ default: m.P2PRoomPanel })));
import {
  buildCanvasGroupEntries,
  loadCollapsedCanvasGroups,
  saveCollapsedCanvasGroups,
  toggleCollapsedCanvasGroup,
} from '../utils/canvasGroups';

export interface NetworkAddressItem {
  name: string;
  address: string;
  type: 'lan' | 'tailscale' | 'local';
}

/** What the visitor chose on the gateway: a room to open, or a new room to create */
export interface InitialCanvasOptions {
  visibility?: RoomVisibility;
  tags?: string[];
  maxMembers?: number;
  defaultGuestRole?: RoomDefaultGuestRole;
  requireApproval?: boolean;
  canvasId?: string;
  title?: string;
  newGroupTitle?: string;
  password?: string;
  width?: number;
  height?: number;
  /** Guest wants to create a room: open the sign-in dialog after entering */
  openLogin?: boolean;
  offline?: boolean;
}

interface ConnectionGatewayProps {
  initialPublicLobby?: boolean;
  thumbnails?: Record<string, string>;
  onOfflineCanvasChange: (change: GalleryCanvasChange) => void;
  onResolve: (targetServerUrl: string, nickname?: string, canvasOptions?: InitialCanvasOptions) => void;
  initialServerUrl?: string;
  onOpenLuminaProject?: () => void;
  onOpenAuth?: (serverUrl: string) => void;
  focusOnOpen?: boolean;
}

type Where = 'here' | 'lan' | 'internet';

/**
 * The first page: pick a room to join or create a new one. Where the server is (this one, the
 * LAN, the internet) is an advanced setting most people never touch.
 */
export const ConnectionGateway: React.FC<ConnectionGatewayProps> = ({ onResolve, initialPublicLobby = false, initialServerUrl = '', onOpenLuminaProject, onOpenAuth, focusOnOpen, thumbnails, onOfflineCanvasChange }) => {
  const { t, language } = useI18n();
  const { user, isGuest, setGuestDisplayName } = useAuth();
  const desktop = typeof window !== 'undefined' ? (window as any).atelierDesktop : null;
  const isDesktop = Boolean(desktop?.isElectron);
  const windowFullscreen = useWindowFullscreen();
  const isMac = desktop?.platform === 'darwin';
  const isAndroid = Boolean((window as any).atelierMobile?.isAndroid);
  // Neither the Android app nor the fixed web address has a server of its own, so "this server" means nothing there
  const noOwnServer = isAndroid || isFixedWebApp();
  // Local app or a page opened on this machine; a shared link opened elsewhere stays collaborative.
  const supportsOfflineMode = OfflineSessionStore.canUseOfflineMode();

  const workspaceIsLocal = !initialServerUrl || isLoopbackServer(initialServerUrl);
  // Recent visits: the newest one this page can open becomes the "continue" card
  const [visits, setVisits] = useState(loadRecentVisits);
  const visitOpenable = (v: RecentVisit) => v.mode === 'offline' ? supportsOfflineMode
    : isDesktop || isAndroid || !(
      (window.location.protocol === 'https:' && v.server!.startsWith('http:')) ||
      (isLoopbackServer(v.server!) && !isLoopbackServer(window.location.origin))
    );
  const lastVisit = visits.find(visitOpenable) ?? null;
  const hasP2PShareInvite = typeof window !== 'undefined' && Boolean(parseP2PShareParams(window.location.search));
  // Open in the mode last used, so a regular of an online room lands on its room list
  const [gatewayMode, setGatewayMode] = useState<'offline' | 'online'>(() =>
    initialPublicLobby || hasP2PShareInvite ? 'online' : supportsOfflineMode && lastVisit?.mode !== 'online' ? 'offline' : 'online'
  );
  const { p2pStarSession } = useSocket();
  const [settings, setSettings] = useState(() => roomSettings());
  const [tab, setTab] = useState<'join' | 'create' | 'create-group'>('join');
  const [publicLobbyOpen, setPublicLobbyOpen] = useState(initialPublicLobby);
  // Primary account: solo mode paints as it, other servers get its name and avatar.
  const [primary, setPrimary] = useState(getPrimaryAccount);
  const [primaryDialogOpen, setPrimaryDialogOpen] = useState(false);
  const [connectGuideOpen, setConnectGuideOpen] = useState(false);
  const [p2pGatewayOpen, setP2PGatewayOpen] = useState<boolean>(() =>
    hasP2PShareInvite || noOwnServer
  );
  useEffect(() => {
    const refresh = () => setPrimary(getPrimaryAccount());
    window.addEventListener(PRIMARY_ACCOUNT_EVENT, refresh);
    return () => window.removeEventListener(PRIMARY_ACCOUNT_EVENT, refresh);
  }, []);
  const [nickname, setNickname] = useState(() => formatLocalArtistDisplayName(user?.displayName, language));
  useEffect(() => {
    setNickname((prev) => (isDefaultLocalArtistName(prev) ? formatLocalArtistDisplayName(user?.displayName, language) : prev));
  }, [language, user?.displayName]);
  const [remember, setRemember] = useState(!isDesktop);
  const galleryId = useId();
  const [galleryTab, setGalleryTab] = useState<'local' | 'cloud'>('local');
  const [cloudGalleryOpened, setCloudGalleryOpened] = useState(false);
  const [galleryRevision, setGalleryRevision] = useState(0);
  const [recentCanvases, setRecentCanvases] = useState<CanvasModel[]>([]);
  const [offlineThumbnails, setOfflineThumbnails] = useState<Record<string, string>>({});
  const [failedPreviews, setFailedPreviews] = useState<Record<string, boolean>>({});
  const [isLocalTunnel, setIsLocalTunnel] = useState(false);

  useEffect(() => {
    if (gatewayMode !== 'offline') return;
    let active = true;
    void OfflineSessionStore.listRecentCanvases().then((list) => {
      if (!active) return;
      setRecentCanvases(list);
      const kept: Record<string, string> = {};
      for (const canvas of list) {
        // 以 IndexedDB 內的最新離線縮圖為準，避免舊版 localStorage props 反覆覆蓋
        const thumbnail = OfflineSessionStore.keptThumbnail(canvas.id);
        if (thumbnail) kept[canvas.id] = thumbnail;
      }
      setOfflineThumbnails((prev) => ({ ...prev, ...kept }));
    }).catch((error) => console.warn('[Gateway] Failed to load offline canvases:', error));
    return () => { active = false; };
  }, [gatewayMode, galleryRevision, thumbnails]);
  // A canvas saved without a thumbnail gets one when its card comes into view, one canvas at a time
  const thumbnailQueue = useRef<Promise<void>>(Promise.resolve());
  const askedThumbnails = useRef(new Map<string, symbol>());
  const makeThumbnail = useCallback((canvasId: string) => {
    if (askedThumbnails.current.has(canvasId)) return;
    const request = Symbol();
    askedThumbnails.current.set(canvasId, request);
    thumbnailQueue.current = thumbnailQueue.current.then(async () => {
      if (askedThumbnails.current.get(canvasId) !== request) return;
      const thumbnail = await OfflineSessionStore.getThumbnail(canvasId);
      if (thumbnail && askedThumbnails.current.get(canvasId) === request) {
        setOfflineThumbnails((prev) => ({ ...prev, [canvasId]: thumbnail }));
      }
    }).catch((error) => console.warn('[Gateway] Failed to draw a thumbnail:', error));
  }, []);
  const refreshPulledCanvas = useCallback((canvasId: string) => {
    askedThumbnails.current.delete(canvasId);
    const thumbnail = OfflineSessionStore.keptThumbnail(canvasId) ?? '';
    setOfflineThumbnails((prev) => ({ ...prev, [canvasId]: thumbnail }));
    if (!thumbnail) makeThumbnail(canvasId);
    setGalleryRevision((revision) => revision + 1);
  }, [makeThumbnail]);
  const handleGalleryCanvasChange = (change: GalleryCanvasChange) => {
    setRecentCanvases((prev) => applyGalleryCanvasChange(prev, change));
    if ('added' in change) {
      const { id } = change.added;
      const thumbnail = OfflineSessionStore.keptThumbnail(id);
      if (thumbnail) setOfflineThumbnails((prev) => ({ ...prev, [id]: thumbnail }));
    } else {
      const id = change.removed;
      askedThumbnails.current.delete(id);
      setOfflineThumbnails(({ [id]: _removed, ...rest }) => rest);
      setFailedPreviews(({ [id]: _removed, ...rest }) => rest);
      const visit = loadRecentVisits().find((entry) => entry.mode === 'offline' && entry.canvasId === id);
      if (visit) setVisits(forgetRecentVisit(visit));
    }
    setGalleryRevision((revision) => revision + 1);
    onOfflineCanvasChange(change);
  };
  const selectGalleryTab = (tab: typeof galleryTab) => {
    if (tab === 'cloud') setCloudGalleryOpened(true);
    setGalleryTab(tab);
  };

  // Where the server is (advanced)
  const [where, setWhere] = useState<Where>(() => noOwnServer ? 'internet' : !initialServerUrl || (workspaceIsLocal && isDesktop) ? 'here' : 'internet');
  const [addresses, setAddresses] = useState<NetworkAddressItem[]>([]);
  const [lanIp, setLanIp] = useState('');
  const [lanPort, setLanPort] = useState('3000');
  const [internetUrl, setInternetUrl] = useState(() => isDesktop && workspaceIsLocal ? '' : initialServerUrl);
  const { bridge: tunnelBridge, url: tunnelUrl, setUrl: setTunnelUrl, ready: tunnelReady } = useCloudflareTunnel(gatewayMode === 'online');
  const [tunnelBusy, setTunnelBusy] = useState(false);
  const [tunnelError, setTunnelError] = useState<string | null>(null);
  const [serverRunning, setServerRunning] = useState(true);
  const [roomsRefresh, setRoomsRefresh] = useState(0);
  // Web only: this site turned out to be static hosting (no /api), so "this server" was swapped for the Internet box
  const [noServerHere, setNoServerHere] = useState(false);
  const leftHereRef = useRef(false);
  const userChoseTabRef = useRef(initialPublicLobby);
  const [ping, setPing] = useState<{ testing: boolean; ok: boolean | null; ms?: number; error?: string }>({ testing: false, ok: null });
  const pingRequest = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const [copied, setCopied] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [qr, setQr] = useState('');

  // Rooms on that server
  const [rooms, setRooms] = useState<CanvasModel[] | null>(null);
  const [roomsError, setRoomsError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [pickedRoom, setPickedRoom] = useState<string | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => loadCollapsedCanvasGroups());

  const handleToggleGroup = (groupId: string) => {
    setCollapsedGroups((prev) => {
      const next = toggleCollapsedCanvasGroup(prev, groupId);
      saveCollapsedCanvasGroups(next);
      return next;
    });
  };

  // New room / canvas group
  const [title, setTitle] = useState('');
  const [groupTitle, setGroupTitle] = useState('');
  const [preset, setPreset] = useState<number | 'custom'>(0);
  const [customWidth, setCustomWidth] = useState(String(PRESETS[0].w));
  const [customHeight, setCustomHeight] = useState(String(PRESETS[0].h));
  const size = preset === 'custom' ? { w: Number(customWidth), h: Number(customHeight) } : PRESETS[preset];
  const validDimension = (value: number) => Number.isInteger(value) && value >= RESIZE_MIN && value <= RESIZE_MAX;
  const validSize = validDimension(size.w) && validDimension(size.h);
  const [usePassword, setUsePassword] = useState(false);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  useEffect(() => {
    if (focusOnOpen) heading.current?.focus({ preventScroll: true });
  }, [focusOnOpen]);

  useEffect(() => {
    const load = async () => {
      // Only the host machine lists its own addresses. On a phone or a shared link this would show
      // someone else's private IPs (VPN / LAN) that usually cannot be reached from here.
      const hostMachine = Boolean(desktop?.server?.getNetworkAddresses) || (!noOwnServer && isLoopbackServer(window.location.origin));
      if (!hostMachine) return;
      try {
        const list: NetworkAddressItem[] = desktop?.server?.getNetworkAddresses
          ? await desktop.server.getNetworkAddresses()
          : (await ApiService.getServerNetwork()).addresses;
        setAddresses(list);
        const lan = list.find((a) => a.type !== 'local');
        if (lan) setLanIp((ip) => ip || lan.address);
      } catch {
        // no list: the address can still be typed in
      }
    };
    void load();
    if (isDesktop) {
      desktop.server.getStatus?.().then((s: any) => setServerRunning(Boolean(s?.isRunning))).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [webPortalUrl, setWebPortalState] = useState<string>(() => getWebPortalUrl());
  useEffect(() => {
    const onPortalChanged = () => setWebPortalState(getWebPortalUrl());
    window.addEventListener(WEB_PORTAL_EVENT, onPortalChanged);
    return () => window.removeEventListener(WEB_PORTAL_EVENT, onPortalChanged);
  }, []);

  const here = isDesktop ? 'http://127.0.0.1:3000' : window.location.origin;
  const remoteLink = parseServerLink(internetUrl);
  const remoteTargetOrigin = resolveServerTargetOrigin(internetUrl) ?? undefined;
  const target = where === 'here' ? here : where === 'internet' ? remoteTargetOrigin :
    lanIp.trim() ? parseServerLink(`http://${lanIp.trim()}:${lanPort.trim() || '3000'}`)?.origin : undefined;
  const connectionError = !target ? (noServerHere && where === 'internet' ? t.gateway.noServerHere : t.gateway.fillInternetUrlFirst) : !isDesktop && !isAndroid && (
    (window.location.protocol === 'https:' && target.startsWith('http:')) ||
    (isLoopbackServer(target) && !isLoopbackServer(here))
  ) ? t.gateway.cannotConnectCheckSettings : null;
  const publicUrl = (target ? publicServerOrigin(target) : null) ??
    (target && isLoopbackServer(target) ? tunnelUrl : null);
  const shareUrl = connectionError
    ? undefined
    : publicUrl
      ? buildRoomShareUrl(publicUrl, undefined, undefined, webPortalUrl)
      : target;
  const locationParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const invitedRoom = (where === 'internet' && remoteLink
    ? remoteLink.searchParams.get('room') || remoteLink.searchParams.get('canvas') || remoteLink.searchParams.get('canvasId')
    : null) || (!isDesktop && where === 'here' && locationParams
    ? locationParams.get('room') || locationParams.get('canvas') || locationParams.get('canvasId')
    : null);

  const resetPing = () => {
    pingRequest.current += 1;
    setPing({ testing: false, ok: null });
  };
  const chooseWhere = (next: Where) => {
    if (next === where) return;
    resetPing();
    setWhere(next);
  };

  const handlePasteOrTypeRemoteLink = (rawInput: string) => {
    setInternetUrl(rawInput);
    resetPing();
    setWhere('internet');
  };

  // The room list follows the chosen server
  useEffect(() => {
    if (gatewayMode === 'offline') return;
    setRooms(null);
    setRoomsError(connectionError);
    if (!target || connectionError) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        if (isDesktop && where === 'here' && desktop?.server?.start) {
          const status = await desktop.server.getStatus?.().catch(() => null);
          if (!status?.isRunning) {
            const started = await desktop.server.start().catch(() => false);
            if (!controller.signal.aborted) setServerRunning(Boolean(started));
          }
        }
        let res = await fetch(`${target}/api/canvases`, { signal: controller.signal });
        if (!res.ok && isDesktop && where === 'here') {
          await new Promise((r) => setTimeout(r, 350));
          res = await fetch(`${target}/api/canvases`, { signal: controller.signal });
        }
        // Web page on static hosting: its own site has no API (404, or the app's HTML as a fallback page).
        // Move to the Internet box once, so the user is asked for a server URL instead of hitting 404s.
        if (!isDesktop && !isAndroid && where === 'here' && !leftHereRef.current &&
            isForeignApiReply(res.status, res.headers.get('content-type'))) {
          if (controller.signal.aborted) return;
          leftHereRef.current = true;
          resetPing();
          setNoServerHere(true);
          setWhere('internet');
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as { canvases: CanvasModel[] };
        if (controller.signal.aborted) return;
        setRooms(data.canvases);
        if (isDesktop && serverRunning && where === 'internet' && target && publicServerOrigin(target) && data.canvases.length > 0) {
          fetch(`${here}/api/canvases`, { signal: controller.signal })
            .then((r) => (r.ok ? r.json() : null))
            .then((localData: { canvases?: CanvasModel[] } | null) => {
              if (controller.signal.aborted) return;
              const localList = localData?.canvases;
              const matchesLocal =
                Array.isArray(localList) &&
                localList.length === data.canvases.length &&
                data.canvases.every((c, idx) => c.id === localList[idx]?.id);
              setIsLocalTunnel(matchesLocal);
              if (matchesLocal) {
                const pub = publicServerOrigin(target);
                if (pub) localStorage.setItem('atelier_public_share_url', pub);
              }
            })
            .catch(() => setIsLocalTunnel(false));
        } else {
          setIsLocalTunnel(false);
        }
        window.dispatchEvent(new Event('atelier:session-retry'));
        if (!userChoseTabRef.current) setTab(invitedRoom || data.canvases.length ? 'join' : 'create');
        setPickedRoom((current) => {
          if (invitedRoom) return data.canvases.some((c) => c.id === invitedRoom) ? invitedRoom : null;
          if (data.canvases.some((c) => c.id === current)) return current;
          // The room last opened on this server comes first, else the top of the list
          const last = lastVisitOn(loadRecentVisits(), target)?.canvasId;
          return last && data.canvases.some((c) => c.id === last) ? last : data.canvases[0]?.id ?? null;
        });
      } catch {
        if (!controller.signal.aborted) setRoomsError(t.gateway.cannotConnectCheckSettings);
      }
    }, 120);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [target, connectionError, invitedRoom, gatewayMode, isDesktop, isAndroid, where, desktop, t.gateway.cannotConnectCheckSettings, roomsRefresh]);

  // "Continue" card: check the last canvas is still there. When the room list above is already
  // loading that server, its answer is reused instead of asking the server twice.
  type ResumeStatus = 'checking' | 'ready' | 'gone' | 'unreachable';
  interface ResumeCheck { status: ResumeStatus; room?: CanvasModel; thumb?: string }
  const [resumeCheck, setResumeCheck] = useState<ResumeCheck & { key: string }>({ key: '', status: 'checking' });
  const [resumeRetry, setResumeRetry] = useState(0);
  const [resumeLeaving, setResumeLeaving] = useState(false);
  const lastVisitKey = lastVisit ? `${lastVisit.mode}|${lastVisit.server ?? ''}|${lastVisit.canvasId}` : '';
  const offlineResumeRevision = lastVisit?.mode === 'offline' ? galleryRevision : 0;
  const resumeFromList = lastVisit?.mode === 'online' && gatewayMode === 'online' && !connectionError
    && normalizeServer(target) === lastVisit.server;
  useEffect(() => {
    if (!lastVisit || resumeFromList) return;
    const key = lastVisitKey;
    let active = true;
    setResumeCheck({ key, status: 'checking' });
    if (lastVisit.mode === 'offline') {
      void OfflineSessionStore.listRecentCanvases().then(async (list) => {
        const room = list.find((c) => c.id === lastVisit.canvasId);
        if (!active) return;
        if (!room) {
          setResumeCheck({ key, status: 'gone' });
          return;
        }
        setResumeCheck({ key, status: 'ready', room });
        const thumb = thumbnails?.[room.id] ?? await OfflineSessionStore.getThumbnail(room.id);
        if (active && thumb) setResumeCheck((prev) => (prev.key === key ? { ...prev, thumb } : prev));
      }).catch(() => { if (active) setResumeCheck({ key, status: 'gone' }); });
      return () => { active = false; };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    fetch(`${lastVisit.server}/api/canvases`, { signal: controller.signal })
      .then((res) => (res.ok && !isForeignApiReply(res.status, res.headers.get('content-type'))
        ? res.json() as Promise<{ canvases?: CanvasModel[] }>
        : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data) => {
        if (!active) return;
        if (!Array.isArray(data?.canvases)) throw new Error('No room list');
        const room = data.canvases.find((c) => c.id === lastVisit.canvasId);
        setResumeCheck(room ? { key, status: 'ready', room } : { key, status: 'gone' });
      })
      .catch(() => { if (active) setResumeCheck({ key, status: 'unreachable' }); })
      .finally(() => clearTimeout(timer));
    return () => {
      active = false;
      controller.abort();
      clearTimeout(timer);
    };
  }, [lastVisitKey, offlineResumeRevision, resumeFromList, resumeRetry]);
  const listRoom = resumeFromList && rooms ? rooms.find((r) => r.id === lastVisit!.canvasId) : undefined;
  const resume: ResumeCheck = resumeFromList
    ? rooms ? (listRoom ? { status: 'ready', room: listRoom } : { status: 'gone' })
      : roomsError ? { status: 'unreachable' } : { status: 'checking' }
    : resumeCheck.key === lastVisitKey ? resumeCheck : { status: 'checking' };

  useEffect(() => {
    setQr('');
    if (!showQr || !shareUrl) return;
    let active = true;
    void import('qrcode')
      .then(({ default: QRCode }) => QRCode.toDataURL(shareUrl, { margin: 1, width: 180 }))
      .then((data) => {
        if (active) setQr(data);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [showQr, shareUrl]);

  const testConnection = async () => {
    if (!target || connectionError) {
      setPing({ testing: false, ok: false, error: connectionError ?? t.gateway.connectionFailed });
      return;
    }
    const request = ++pingRequest.current;
    setPing({ testing: true, ok: null });
    const start = performance.now();
    let health = await ApiService.checkServerHealth(target);
    if (!health.ok && isLocalTunnel) {
      health = await ApiService.checkServerHealth(here);
    }
    if (request !== pingRequest.current) return;
    const ok = health.ok && health.status === 'ok';
    setPing(ok ? { testing: false, ok: true, ms: Math.round(performance.now() - start) } : { testing: false, ok: false, error: health.error || t.gateway.connectionFailed });
    if (ok) {
      setRoomsRefresh((n) => n + 1);
      window.dispatchEvent(new Event('atelier:session-retry'));
    }
  };

  const toggleTunnel = async () => {
    if (!tunnelBridge || tunnelBusy) return;
    setTunnelBusy(true);
    setTunnelError(null);
    try {
      if (tunnelUrl) {
        if (await tunnelBridge.stopTunnel()) {
          void tunnelLobbyPublisher.unpublishBuiltInTunnelRooms();
          setTunnelUrl(null);
        }
        else setTunnelError(t.gateway.tunnelStopFailed);
      } else {
        const result = await tunnelBridge.startTunnel();
        if (result.success && result.url) {
          if (!tunnelBridge.onTunnelStatus) setTunnelUrl(result.url);
          setServerRunning(true);
        } else setTunnelError(tunnelFailureMessage(t.gateway, result));
      }
    } catch {
      setTunnelError(tunnelUrl ? t.gateway.tunnelStopFailed : t.gateway.tunnelStartFailed);
    } finally {
      setTunnelBusy(false);
    }
  };

  const toggleServer = async () => {
    if (!desktop?.server) return;
    if (serverRunning) {
      await desktop.server.stop();
      setServerRunning(false);
    } else {
      const started = Boolean(await desktop.server.start());
      setServerRunning(started);
      if (started) setRoomsRefresh((n) => n + 1);
    }
  };

  const filteredRooms = (rooms ?? []).filter((r) => `${r.group?.title ?? ''} ${r.title}`.toLowerCase().includes(query.trim().toLowerCase()));
  const roomEntries = buildCanvasGroupEntries(filteredRooms);
  const getRoomPreviewUrl = (r: CanvasModel): string | undefined => {
    if (thumbnails?.[r.id]) return thumbnails[r.id];
    if (r.hasPassword || failedPreviews[r.id] || !target || connectionError) return undefined;
    const previewHost = isLocalTunnel ? here : target;
    return `${previewHost}/api/share-preview/${encodeURIComponent(r.id)}?v=${r.latestSeq ?? 0}`;
  };
  const renderRoomButton = (r: CanvasModel, inGroup = false) => {
    const previewUrl = getRoomPreviewUrl(r);
    return (
      <button key={r.id} type="button" role="radio" aria-checked={pickedRoom === r.id} onClick={() => setPickedRoom(r.id)}
        aria-label={`${r.title} (${r.width}×${r.height}${r.hasPassword ? ` · ${t.gateway.requiresPassword}` : ''})`}
        onDoubleClick={() => enter({ canvasId: r.id })}
        className={`flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left transition ${pickedRoom === r.id ? 'border-indigo-400 bg-indigo-600/20' : 'border-transparent hover:bg-neutral-800'}`}>
        <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${pickedRoom === r.id ? 'border-indigo-400 bg-indigo-500' : 'border-neutral-600'}`} aria-hidden="true">
          {pickedRoom === r.id && <Check className="h-3 w-3 text-white" />}
        </span>
        <span className="flex h-11 w-16 shrink-0 items-center justify-center overflow-hidden rounded-md border border-neutral-700/80 bg-neutral-900" aria-hidden="true">
          {previewUrl ? (
            <img
              src={previewUrl}
              alt=""
              loading="lazy"
              onError={() => setFailedPreviews((prev) => ({ ...prev, [r.id]: true }))}
              className="h-full w-full object-cover object-center"
            />
          ) : r.hasPassword ? (
            <Lock className="h-4 w-4 text-amber-400/80" />
          ) : (
            <Palette className="h-4 w-4 text-neutral-500" />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-white">{r.title}</span>
          {!inGroup && r.group && <span className="block truncate text-[10px] text-indigo-300">{r.group.title}</span>}
          <span className="block text-[11px] text-neutral-500">{r.width} × {r.height}</span>
        </span>
        {r.hasPassword && <span className="flex items-center gap-1 text-[11px] text-amber-300"><Lock className="h-3 w-3" />{t.gateway.requiresPassword}</span>}
      </button>
    );
  };
  const picked = rooms?.find((r) => r.id === pickedRoom) ?? null;
  const canCreate = true;
  const ready =
    Boolean(target && !connectionError) &&
    (tab === 'join'
      ? Boolean(picked)
      : tab === 'create-group'
        ? Boolean(groupTitle.trim()) && (!usePassword || Boolean(password.trim()))
        : validSize && Boolean(title.trim()) && (!usePassword || Boolean(password.trim())));

  // No login while this server's API is unreachable: the dialog could only fail (e.g. a static host's 404)
  const authBlocked = Boolean(connectionError || roomsError);
  const openAuth = () => {
    if (!target || authBlocked) return;
    onOpenAuth?.(isLocalTunnel ? here : target);
  };

  const persistRemember = () => {
    if (remember) {
      localStorage.setItem('atelier_gateway_resolved', 'true');
      localStorage.setItem('atelier_gateway_skip_on_launch', 'true');
    } else {
      localStorage.removeItem('atelier_gateway_resolved');
      localStorage.removeItem('atelier_gateway_skip_on_launch');
    }
  };

  const lobbyGuest = !user || isGuest || isLocalArtistUser(user);
  const enter = (options: InitialCanvasOptions) => {
    if (!target || connectionError) return;
    persistRemember();
    if (isLocalTunnel && publicUrl) {
      localStorage.setItem('atelier_public_share_url', publicUrl);
    } else if (where === 'here') {
      localStorage.removeItem('atelier_public_share_url');
    }
    if ((isGuest || (publicLobbyOpen && lobbyGuest)) && nickname.trim()) setGuestDisplayName(nickname.trim());
    onResolve(isLocalTunnel ? here : target, nickname.trim() || undefined, options);
  };

  const startSoloOffline = (canvasId?: string) => {
    if (!canvasId && !validSize) return;
    persistRemember();
    // With a primary account the solo artist is that account; the nickname field is hidden then.
    if (!primary && nickname.trim() && nickname.trim() !== user?.displayName) setGuestDisplayName(nickname.trim());
    onResolve('offline', nickname.trim() || undefined, canvasId ? { canvasId, offline: true } : {
      title: title.trim() || t.gateway.offlineDefaultCanvasName,
      width: size.w,
      height: size.h,
      offline: true,
    });
  };

  const resumeLast = () => {
    if (!lastVisit || resume.status !== 'ready') return;
    if (lastVisit.mode === 'offline') {
      startSoloOffline(lastVisit.canvasId);
      return;
    }
    // Same server as the form: the usual way in, which also keeps the share link in step
    if (resumeFromList) {
      enter({ canvasId: lastVisit.canvasId });
      return;
    }
    persistRemember();
    if (isGuest && nickname.trim() && nickname.trim() !== user?.displayName) setGuestDisplayName(nickname.trim());
    onResolve(lastVisit.server!, nickname.trim() || undefined, { canvasId: lastVisit.canvasId });
  };
  const retryResume = () => {
    if (resumeFromList) setRoomsRefresh((n) => n + 1);
    else setResumeRetry((n) => n + 1);
  };
  const forgetLast = () => {
    if (!lastVisit || resumeLeaving) return;
    const visit = lastVisit;
    setResumeLeaving(true);
    // Let the card fade out first; the next most recent canvas (if any) rises in its place
    window.setTimeout(() => {
      setVisits(forgetRecentVisit(visit));
      setResumeLeaving(false);
    }, 160);
  };

  const canvasSizes = (hint: string, selectedStyle: string) => (
    <div className="space-y-1.5">
      <span className="text-xs font-semibold text-neutral-200">{t.canvas.newSize}</span>
      <div role="group" aria-label={t.canvas.newSize} className="flex flex-wrap gap-1.5">
        {PRESETS.map((item, index) => (
          <button key={item.label} type="button" aria-pressed={preset === index} onClick={() => setPreset(index)}
            className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${preset === index ? selectedStyle : 'border-neutral-700 text-neutral-300 hover:bg-neutral-800'}`}>
            {getPresetLabel(index, item.label, t)}<span className="ml-1 text-neutral-300/80">{item.w}×{item.h}</span>
          </button>
        ))}
        <button type="button" aria-pressed={preset === 'custom'} onClick={() => setPreset('custom')}
          className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${preset === 'custom' ? selectedStyle : 'border-neutral-700 text-neutral-300 hover:bg-neutral-800'}`}>
          {t.canvas.customSize}
        </button>
      </div>
      {preset === 'custom' && (
        <>
          <div className="grid grid-cols-2 gap-2">
            {([
              [t.canvas.width, customWidth, setCustomWidth],
              [t.canvas.height, customHeight, setCustomHeight],
            ] as const).map(([label, value, setValue]) => (
              <label key={label} className="grid gap-1 text-xs text-neutral-300">
                <span>{label} (px)</span>
                <input type="number" min={RESIZE_MIN} max={RESIZE_MAX} step={1} required value={value}
                  onChange={(event) => setValue(event.target.value)} aria-invalid={!validDimension(Number(value))}
                  className="atelier-field h-9 min-w-0 px-3 font-mono" />
              </label>
            ))}
          </div>
          <p className="text-[11px] text-neutral-400">{RESIZE_MIN}–{RESIZE_MAX} px</p>
        </>
      )}
      <CanvasSizeNote width={size.w} height={size.h} onUse={(w, h) => { setPreset('custom'); setCustomWidth(String(w)); setCustomHeight(String(h)); }} />
      <p className="text-[11px] text-neutral-400">{hint}</p>
    </div>
  );

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (gatewayMode === 'offline') {
      startSoloOffline();
      return;
    }
    if (!ready || publicLobbyOpen) return;
    if (tab === 'join' && picked) enter({ canvasId: picked.id });
    else if (tab === 'create-group' && canCreate) {
      const gName = groupTitle.trim();
      enter({
        title: title.trim() || t.gateway.groupCanvasDefaultTitle.replace('{group}', gName),
        newGroupTitle: gName,
        width: 2048,
        height: 2048,
        password: usePassword ? password.trim() : undefined,
      });
    } else if (tab === 'create' && canCreate) {
      enter({ ...settings, title: title.trim(), width: size.w, height: size.h, password: usePassword ? password.trim() : undefined });
    }
  };

  const switchToOnlineMode = () => {
    userChoseTabRef.current = false;
    setTab('join');
    if (isDesktop && where === 'internet' && !remoteLink) setWhere('here');
    setGatewayMode('online');
    setRoomsRefresh((n) => n + 1);
  };

  const tabBtn = (id: typeof tab, icon: React.ReactNode, label: string, hint: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === id}
      aria-controls={`gateway-${id}`}
      id={`gateway-tab-${id}`}
      onClick={() => {
        userChoseTabRef.current = true;
        setTab(id);
      }}
      className={`flex min-w-0 items-start gap-2.5 rounded-2xl border p-3 text-left transition ${
        tab === id
          ? 'border-indigo-400 bg-indigo-600/20 text-white shadow-lg shadow-indigo-500/10'
          : 'border-neutral-800 bg-neutral-900/60 text-neutral-300 hover:border-neutral-600 hover:bg-neutral-900'
      }`}
    >
      <span
        className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition ${
          tab === id ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/30' : 'bg-neutral-800 text-neutral-300'
        }`}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-bold leading-snug [overflow-wrap:anywhere]">{label}</span>
        <span className="mt-0.5 block text-[11px] leading-snug text-neutral-400">{hint}</span>
      </span>
    </button>
  );

  const pickedPreviewUrl = picked ? getRoomPreviewUrl(picked) : undefined;
  const resumeRoom = resume.room;
  const resumePreview = !lastVisit ? undefined
    : (lastVisit.mode === 'offline'
      ? offlineThumbnails[lastVisit.canvasId] ?? OfflineSessionStore.keptThumbnail(lastVisit.canvasId) ?? resume.thumb ?? thumbnails?.[lastVisit.canvasId]
      : thumbnails?.[lastVisit.canvasId] ?? resume.thumb) ?? (
      lastVisit.mode === 'online' && resumeRoom && !resumeRoom.hasPassword && !failedPreviews[resumeRoom.id]
        ? `${lastVisit.server}/api/share-preview/${encodeURIComponent(resumeRoom.id)}?v=${resumeRoom.latestSeq ?? 0}`
        : undefined);
  const resumePlace = !lastVisit ? '' : lastVisit.mode === 'offline' ? t.gateway.resumeSolo
    : lastVisit.server === normalizeServer(here) ? t.gateway.whereThisServer
      : parseServerLink(lastVisit.server!)?.host ?? lastVisit.server!;
  const resumeNote = resume.status === 'checking' ? t.gateway.resumeChecking
    : resume.status === 'gone' ? t.gateway.resumeGone
      : resume.status === 'unreachable' ? t.gateway.resumeUnreachable : '';
  const effectiveNickname = (lobbyGuest ? nickname.trim() : user?.displayName) || user?.displayName || nickname.trim();
  const resumeDimmed = resume.status === 'gone' || resume.status === 'unreachable';

  return (
    <div
      className={`atelier-gateway fixed inset-0 z-50 flex flex-col overflow-hidden bg-neutral-950 text-neutral-200${focusOnOpen ? ' atelier-gateway-enter' : ''}`}
      style={{
        paddingTop: 'env(safe-area-inset-top, 0px)',
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
        paddingLeft: 'env(safe-area-inset-left, 0px)',
        paddingRight: 'env(safe-area-inset-right, 0px)',
      }}
    >
      {isDesktop && !windowFullscreen && (
        <div
          className="atelier-drag-region flex h-7 min-h-[28px] shrink-0 items-center justify-between border-b border-neutral-800/90 bg-neutral-950 px-2.5 text-[11px] text-neutral-300 select-none"
          style={isMac ? { paddingLeft: '76px', minHeight: '28px' } : { paddingRight: '142px', minHeight: '28px' }}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <img src={`${(import.meta as any).env?.BASE_URL || './'}logo.svg`} alt="" aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate font-semibold text-neutral-100">Lumina Drift</span>
            {t.brand && t.brand !== 'Lumina Drift' && (
              <span className="truncate text-neutral-400">{t.brand}</span>
            )}
          </div>
        </div>
      )}

      {/* Non-blocking startup intro animation banner showing creator 星火セイカ (hidden on narrow phone so it never covers the header title) */}
      <div aria-hidden="true" className={`atelier-startup-splash pointer-events-none fixed inset-x-0 ${isDesktop && !windowFullscreen ? 'top-10' : 'top-4'} z-[60] hidden justify-center px-4 sm:flex`}>
        <div className="flex items-center gap-2.5 rounded-full border border-cyan-400/50 bg-neutral-900/95 px-4 py-2 text-xs font-bold text-white shadow-xl shadow-cyan-500/20 backdrop-blur-md">
          <span className="atelier-motion-animate inline-block h-2 w-2 animate-ping rounded-full bg-cyan-400" />
          <span className="bg-gradient-to-r from-cyan-300 via-indigo-200 to-fuchsia-300 bg-clip-text text-transparent">
            Lumina Drift
          </span>
          <span className="text-neutral-500">·</span>
          <span className="text-amber-200">✨ 製作者：星火セイカ</span>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
      <form onSubmit={submit} className="mx-auto flex min-h-full w-full max-w-2xl flex-col gap-4 px-4 py-6 sm:py-10">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <img src={`${(import.meta as any).env?.BASE_URL || './'}logo.svg`} alt="" aria-hidden="true" className="h-11 w-11 shrink-0" />
            <div>
              <h1 ref={heading} tabIndex={-1} className="text-lg font-black text-white outline-none">Lumina Drift{t.brand && t.brand !== 'Lumina Drift' && <> <span className="font-semibold text-neutral-300">{t.brand}</span></>}</h1>
              <p className="text-xs text-neutral-400">{t.gateway.tagline}</p>
            </div>
          </div>
          <div
            data-creator-badge="星火セイカ"
            className="atelier-creator-pop flex items-center gap-1.5 rounded-full border border-indigo-400/40 bg-gradient-to-r from-indigo-500/15 via-cyan-500/15 to-fuchsia-500/15 px-3 py-1 text-xs font-semibold text-indigo-100 shadow-sm"
          >
            <span className="text-amber-300" aria-hidden="true">✦</span>
            <span>製作者：星火セイカ</span>
          </div>
        </header>

        <WebAppHomeCards />

        {/* Continue: one tap back to the canvas last opened, once it is confirmed to still be there */}
        {lastVisit && (
          <section
            key={lastVisitKey}
            data-resume-card={lastVisit.canvasId}
            data-state={resume.status}
            aria-label={t.gateway.resumeHeading}
            className={`atelier-resume-card atelier-gateway-card flex items-center gap-1 rounded-2xl border p-1.5 transition-colors${resumeLeaving ? ' is-leaving' : ''} ${
              resume.status === 'ready'
                ? 'border-cyan-400/50 bg-gradient-to-r from-cyan-500/10 via-indigo-500/10 to-fuchsia-500/10'
                : 'border-neutral-800 bg-neutral-900/60'
            }`}
          >
            <button
              type="button"
              onClick={resumeLast}
              disabled={resume.status !== 'ready'}
              aria-label={t.gateway.resumeAria.replace('{title}', resumeRoom?.title ?? lastVisit.title)}
              aria-describedby={resumeNote ? 'gateway-resume-note' : undefined}
              className="group flex min-w-0 flex-1 items-center gap-3 rounded-xl p-1 text-left transition enabled:hover:bg-neutral-800/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 disabled:cursor-default"
            >
              <span className={`flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-neutral-800 bg-neutral-900 p-1 transition sm:h-20 sm:w-20${resumeDimmed ? ' opacity-50 grayscale' : ''}`}>
                {resumePreview ? (
                  <img
                    src={resumePreview}
                    alt=""
                    aria-hidden="true"
                    onError={() => resumeRoom && setFailedPreviews((prev) => ({ ...prev, [resumeRoom.id]: true }))}
                    className="h-full w-full object-contain"
                  />
                ) : resumeRoom?.hasPassword ? (
                  <Lock className="h-5 w-5 text-amber-300/80" aria-hidden="true" />
                ) : (
                  <Palette className="h-5 w-5 text-neutral-500" aria-hidden="true" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[11px] font-semibold text-cyan-300">{t.gateway.resumeHeading}</span>
                <span className="block truncate text-sm font-bold text-white">{resumeRoom?.title ?? lastVisit.title}</span>
                <span className="block truncate text-[11px] text-neutral-400">
                  {resumePlace} · {resumeRoom?.width ?? lastVisit.width} × {resumeRoom?.height ?? lastVisit.height}
                </span>
                {resumeNote && (
                  <span id="gateway-resume-note" className={`mt-0.5 block truncate text-[11px] ${resumeDimmed ? 'text-amber-300' : 'text-neutral-400'}`}>
                    {resumeNote}
                  </span>
                )}
              </span>
              {resume.status === 'ready' && (
                <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-cyan-500 text-neutral-950 shadow-lg shadow-cyan-500/20 transition group-hover:scale-105">
                  <ChevronRight className="h-5 w-5" />
                </span>
              )}
              {resume.status === 'checking' && (
                <RefreshCw aria-hidden="true" className="atelier-motion-animate h-4 w-4 shrink-0 animate-spin text-neutral-500" />
              )}
            </button>
            {resumeDimmed && (
              <div className="flex shrink-0 flex-col gap-1 pr-0.5">
                {resume.status === 'unreachable' && (
                  <button type="button" onClick={retryResume} title={t.gateway.resumeRetry} aria-label={t.gateway.resumeRetry}
                    className="flex h-8 w-8 items-center justify-center rounded-lg border border-neutral-700 text-neutral-300 transition hover:border-cyan-400 hover:text-white">
                    <RefreshCw className="h-4 w-4" />
                  </button>
                )}
                <button type="button" onClick={forgetLast} title={t.gateway.resumeForget} aria-label={t.gateway.resumeForget}
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-neutral-700 text-neutral-300 transition hover:border-rose-400 hover:text-white">
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}
          </section>
        )}

        {/* Primary Mode Selector: Solo Offline vs Online Collaborative (local app or localhost page only) */}
        {supportsOfflineMode && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => setGatewayMode('offline')}
            aria-pressed={gatewayMode === 'offline'}
            className={`atelier-gateway-card flex items-start gap-3 rounded-2xl border p-3 text-left transition ${
              gatewayMode === 'offline'
                ? 'border-cyan-400 bg-cyan-500/15 text-white shadow-lg shadow-cyan-500/10'
                : 'border-neutral-800 bg-neutral-900/60 text-neutral-300 hover:border-neutral-600'
            }`}
          >
            <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${gatewayMode === 'offline' ? 'bg-cyan-500 text-neutral-950' : 'bg-neutral-800 text-neutral-300'}`}>
              <Palette className="h-5 w-5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-bold">{t.gateway.modeSoloOffline}</span>
              <span className="mt-0.5 block text-[11px] leading-snug text-neutral-400">{t.gateway.modeSoloOfflineDesc}</span>
            </span>
          </button>

          <button
            type="button"
            onClick={switchToOnlineMode}
            aria-pressed={gatewayMode === 'online'}
            className={`atelier-gateway-card flex items-start gap-3 rounded-2xl border p-3 text-left transition ${
              gatewayMode === 'online'
                ? 'border-indigo-400 bg-indigo-600/20 text-white shadow-lg shadow-indigo-500/10'
                : 'border-neutral-800 bg-neutral-900/60 text-neutral-300 hover:border-neutral-600'
            }`}
          >
            <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${gatewayMode === 'online' ? 'bg-indigo-600 text-white' : 'bg-neutral-800 text-neutral-300'}`}>
              <Globe className="h-5 w-5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-bold">{t.gateway.modeOnlineCollab}</span>
              <span className="mt-0.5 block text-[11px] leading-snug text-neutral-400">{t.gateway.modeOnlineCollabDesc}</span>
            </span>
          </button>
        </div>
        )}

        {/* How to paint together: one obvious way in to the connect guide */}
        <button type="button" onClick={() => setConnectGuideOpen(true)}
          className="atelier-connect-btn flex w-full items-center gap-3 rounded-2xl border border-cyan-400/40 bg-gradient-to-r from-cyan-500/15 via-indigo-500/15 to-fuchsia-500/15 p-3 text-left text-white transition hover:border-cyan-300/70">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-cyan-500/20 text-cyan-200">
            <Network className="h-5 w-5" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-bold">{t.connectGuide.gatewayButton}</span>
            <span className="mt-0.5 block text-[11px] leading-snug text-neutral-300">{t.connectGuide.gatewayHint}</span>
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-cyan-300" />
        </button>

        {/* Who you are */}
        <section className="atelier-gateway-card rounded-2xl border border-neutral-800 bg-neutral-900/60 p-3">
          {gatewayMode === 'offline' && primary ? (
            <div className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-2 text-xs text-neutral-300" title={t.auth.primaryTooltip}>
                {primary.avatarUrl
                  ? <img src={primary.avatarUrl} alt="" className="h-7 w-7 shrink-0 rounded-full object-cover" />
                  : <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-[11px] font-bold text-white">{primary.displayName.slice(0, 1)}</span>}
                <span className="truncate">{t.auth.primaryAccount}：<span className="font-semibold text-white">{primary.displayName}</span></span>
              </span>
              <button type="button" onClick={clearPrimaryAccount}
                className="shrink-0 rounded-lg border border-neutral-700 px-2.5 py-1 text-[11px] text-neutral-300 hover:bg-neutral-800">
                {t.auth.primaryLogout}
              </button>
            </div>
          ) : gatewayMode === 'offline' || isGuest ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-semibold text-neutral-200">{t.gateway.nickname}</span>
                  {gatewayMode === 'online' && (
                    <span className="block text-[11px] text-neutral-500">{t.gateway.guestNotice}</span>
                  )}
                </div>
                {onOpenAuth && gatewayMode === 'online' && (
                  <button
                    type="button"
                    onClick={openAuth}
                    disabled={authBlocked}
                    className="flex shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:pointer-events-none disabled:opacity-40"
                  >
                    <LogIn className="h-3.5 w-3.5" />
                    <span>{t.navbar.loginRegister}</span>
                  </button>
                )}
                {gatewayMode === 'offline' && accountBridgeAvailable() && (
                  <button type="button" onClick={() => setPrimaryDialogOpen(true)} title={t.auth.primaryTooltip}
                    className="flex shrink-0 items-center gap-1.5 rounded-lg border border-indigo-500/50 px-3 py-1.5 text-xs font-semibold text-indigo-200 transition hover:bg-indigo-600/20">
                    <LogIn className="h-3.5 w-3.5" />
                    <span>{t.auth.primaryLogin}</span>
                  </button>
                )}
              </div>
              <input value={nickname} onChange={(e) => setNickname(e.target.value)} maxLength={24} placeholder={t.gateway.nicknamePlaceholder}
                className="atelier-field h-9 w-full px-3 text-sm" />
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-neutral-300">{t.gateway.loggedInAs}<span className="font-semibold text-white">{user?.displayName}</span></p>
              {onOpenAuth && (
                <button
                  type="button"
                  onClick={openAuth}
                  disabled={authBlocked}
                  className="rounded-lg border border-neutral-700 px-2.5 py-1 text-[11px] text-neutral-300 hover:bg-neutral-800 disabled:pointer-events-none disabled:opacity-40"
                >
                  {t.navbar.loginRegister}
                </button>
              )}
            </div>
          )}
        </section>

        {gatewayMode === 'offline' ? (
          <section className="atelier-gateway-card min-w-0 space-y-3 rounded-2xl border border-cyan-500/30 bg-neutral-900/70 p-4">
            <div
              role="tablist"
              aria-label={t.settings.cloudSyncGalleryTabs}
              className="grid grid-cols-2 gap-1 rounded-lg bg-neutral-950/60 p-1"
              onKeyDown={(event) => {
                let nextTab: typeof galleryTab;
                switch (event.key) {
                  case 'ArrowLeft':
                  case 'ArrowRight': nextTab = galleryTab === 'local' ? 'cloud' : 'local'; break;
                  case 'Home': nextTab = 'local'; break;
                  case 'End': nextTab = 'cloud'; break;
                  default: return;
                }
                event.preventDefault();
                selectGalleryTab(nextTab);
                event.currentTarget.querySelector<HTMLButtonElement>(`[data-gallery-tab="${nextTab}"]`)?.focus();
              }}
            >
              {(['local', 'cloud'] as const).map((id) => (
                <button
                  key={id}
                  id={`${galleryId}-${id}-tab`}
                  type="button"
                  role="tab"
                  data-gallery-tab={id}
                  aria-selected={galleryTab === id}
                  aria-controls={`${galleryId}-${id}-panel`}
                  tabIndex={galleryTab === id ? 0 : -1}
                  onClick={() => selectGalleryTab(id)}
                  className="min-h-11 min-w-0 rounded-md px-2 py-1.5 text-xs font-semibold text-neutral-300 hover:bg-neutral-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 aria-selected:bg-cyan-950 aria-selected:text-cyan-100"
                >
                  {id === 'local' ? t.settings.cloudSyncGalleryLocal : t.settings.tabCloudSync}
                </button>
              ))}
            </div>
            <div id={`${galleryId}-local-panel`} role="tabpanel" aria-labelledby={`${galleryId}-local-tab`} hidden={galleryTab !== 'local'}>
              <GalleryStacksSection
                canvases={recentCanvases}
                thumbnails={{ ...(thumbnails ?? {}), ...offlineThumbnails }}
                onNeedThumbnail={makeThumbnail}
                onOpenCanvas={startSoloOffline}
                onCanvasChange={handleGalleryCanvasChange}
                onApplyPresetSize={(w, h) => {
                  setPreset('custom');
                  setCustomWidth(String(w));
                  setCustomHeight(String(h));
                }}
                currentWidth={size.w}
                currentHeight={size.h}
                currentDpi={300}
              />
            </div>
            <div
              id={`${galleryId}-cloud-panel`}
              role="tabpanel"
              aria-labelledby={`${galleryId}-cloud-tab`}
              hidden={galleryTab !== 'cloud'}
              className="min-w-0"
              onKeyDown={(event) => {
                if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
              }}
            >
              {cloudGalleryOpened && (
                <CloudSyncPanel variant="gallery" onPulled={refreshPulledCanvas} onOpenCanvas={startSoloOffline} />
              )}
            </div>
            <label className="block space-y-1">
              <span className="text-xs font-semibold text-neutral-200">{t.gateway.roomName}</span>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={60}
                placeholder={t.gateway.offlineDefaultCanvasName}
                className="atelier-field h-9 w-full px-3 text-sm"
              />
            </label>
            {canvasSizes(t.gateway.offlineZeroNetworkHint, 'border-cyan-400 bg-cyan-600 text-white')}
            {onOpenLuminaProject && (
              <div className="pt-1">
                <button
                  type="button"
                    onClick={onOpenLuminaProject}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-neutral-700 bg-neutral-800/80 px-4 py-2.5 text-xs font-semibold text-neutral-100 transition hover:border-cyan-400/60 hover:bg-neutral-800"
                >
                  <FolderOpen className="h-4 w-4 text-cyan-400" />
                  <span>{t.gateway.offlineOpenLuminaButton}</span>
                </button>
              </div>
            )}
          </section>
        ) : (
          <>
            <button type="button" data-open-public-lobby-btn="" aria-haspopup="dialog"
              onClick={() => setPublicLobbyOpen(true)}
              className="flex items-center gap-3 rounded-2xl border border-cyan-400/50 bg-cyan-950/40 p-4 text-left hover:bg-cyan-900/50">
              <Globe className="h-6 w-6 shrink-0 text-cyan-300" />
              <span className="min-w-0">
                <strong className="block text-sm text-cyan-100">{t.publicLobby.openLobbyWindowBtn}</strong>
                <span className="block text-xs text-neutral-300">{t.publicLobby.openLobbyWindowDesc}</span>
              </span>
            </button>
            {/* Phase 2.5.1: Pure-mobile serverless WebRTC P2P quick room entry */}
            <section className="atelier-gateway-card space-y-2 rounded-2xl border border-cyan-500/35 bg-cyan-950/15 p-3">
              <button
                type="button"
                onClick={() => setP2PGatewayOpen((v) => !v)}
                aria-expanded={p2pGatewayOpen}
                className="flex w-full items-center justify-between gap-2 text-left"
              >
                <div className="min-w-0">
                  <span className="block text-xs font-bold text-cyan-200">{t.server.modeP2PTitle}</span>
                  <span className="block text-[11px] text-neutral-300">{t.server.modeP2PDesc}</span>
                </div>
                <ChevronDown className={`h-4 w-4 shrink-0 text-cyan-300 transition ${p2pGatewayOpen ? 'rotate-180' : ''}`} />
              </button>
              {p2pGatewayOpen && (
                <React.Suspense fallback={null}>
                  <P2PRoomPanel
                    compact
                    hasActiveCanvas={false}
                    onEnsureCanvasForHost={async () => {
                      const created = await OfflineSessionStore.createCanvas({
                        title: title.trim() || t.gateway.offlineDefaultCanvasName,
                        width: size.w,
                        height: size.h,
                      });
                      return { canvas: created.canvas, layers: created.layers };
                    }}
                    onHostCanvasReady={(canvasId) => {
                      startSoloOffline(canvasId);
                    }}
                  />
                </React.Suspense>
              )}
            </section>

            {/* Quick Remote Link / Server Connection Bar */}
            <section className="atelier-gateway-card space-y-2 rounded-2xl border border-indigo-500/30 bg-neutral-900/70 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-bold text-indigo-200">
                  <Globe className="h-3.5 w-3.5 text-indigo-400" />
                  <span>{t.gateway.serverLocationAria}</span>
                </span>
                <div className="flex flex-wrap gap-1">
                  {/* Without a server of its own, "this server" would point at the app itself. */}
                  {!noOwnServer && (
                  <button
                    type="button"
                    onClick={() => chooseWhere('here')}
                    className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                      where === 'here'
                        ? 'border-indigo-400 bg-indigo-600 text-white'
                        : 'border-neutral-700 bg-neutral-800/80 text-neutral-300 hover:bg-neutral-800'
                    }`}
                  >
                    {t.gateway.whereThisServer}
                  </button>
                  )}
                  <button
                    type="button"
                    onClick={() => chooseWhere('internet')}
                    className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                      where === 'internet'
                        ? 'border-indigo-400 bg-indigo-600 text-white'
                        : 'border-neutral-700 bg-neutral-800/80 text-neutral-300 hover:bg-neutral-800'
                    }`}
                  >
                    {t.gateway.whereInternet}
                  </button>
                  <button
                    type="button"
                    onClick={() => chooseWhere('lan')}
                    className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                      where === 'lan'
                        ? 'border-indigo-400 bg-indigo-600 text-white'
                        : 'border-neutral-700 bg-neutral-800/80 text-neutral-300 hover:bg-neutral-800'
                    }`}
                  >
                    {t.gateway.whereSameWifi}
                  </button>
                </div>
              </div>

              {where === 'lan' && (
                <div className="space-y-1.5">
                  {addresses.filter((a) => a.type !== 'local').length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {addresses.filter((a) => a.type !== 'local').map((a) => (
                        <button key={a.address} type="button" onClick={() => { setLanIp(a.address); resetPing(); }} aria-pressed={lanIp === a.address}
                          className={`rounded-md border px-2 py-1 text-[11px] ${lanIp === a.address ? 'border-indigo-400 bg-indigo-600 text-white' : 'border-neutral-700 text-neutral-300'}`}>
                          {a.address}<span className="ml-1 text-neutral-400">{a.type === 'tailscale' ? 'Tailscale' : a.name}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="flex gap-1.5">
                    <input value={lanIp} onChange={(e) => { setLanIp(e.target.value); resetPing(); }} placeholder={t.gateway.lanHostIpPlaceholder} aria-label={t.gateway.lanHostIpAria} className="atelier-field h-8 min-w-0 flex-1 px-2 text-xs" />
                    <input value={lanPort} onChange={(e) => { setLanPort(e.target.value); resetPing(); }} placeholder="3000" aria-label={t.gateway.portAria} inputMode="numeric" className="atelier-field h-8 w-20 px-2 text-xs" />
                  </div>
                </div>
              )}
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                {where === 'internet' && (
                  <input value={internetUrl} onChange={(e) => handlePasteOrTypeRemoteLink(e.target.value)}
                    placeholder="https://example.trycloudflare.com" aria-label={t.gateway.serverUrlAria}
                    className="atelier-field h-9 min-w-0 flex-1 px-3 text-xs font-mono" />
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={testConnection} disabled={ping.testing}
                    className="flex h-9 shrink-0 items-center gap-1.5 rounded-xl border border-indigo-500/50 bg-indigo-600/25 px-3.5 text-xs font-semibold text-indigo-100 transition hover:bg-indigo-600/40">
                    <RefreshCw className={'h-3.5 w-3.5' + (ping.testing ? ' animate-spin' : '')} />
                    <span>{t.gateway.testConnection}</span>
                  </button>
                  {isDesktop && (
                    <button
                      type="button"
                      onClick={toggleServer}
                      aria-pressed={serverRunning}
                      className={`flex h-9 items-center gap-1.5 rounded-xl border px-3 text-[11px] font-medium transition ${
                        serverRunning
                          ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200 hover:bg-emerald-950/50'
                          : 'border-neutral-700 bg-neutral-800/80 text-neutral-300 hover:bg-neutral-800'
                      }`}
                    >
                      <span className={`h-2 w-2 rounded-full ${serverRunning ? 'bg-emerald-400' : 'bg-neutral-500'}`} aria-hidden="true" />
                      <span>{t.gateway.localServer}{serverRunning ? t.gateway.serverRunningClickStop : t.gateway.serverStoppedClickStart}</span>
                    </button>
                  )}
                </div>
              </div>
              {ping.ok === true && (
                <p className="text-[11px] text-emerald-300">{t.gateway.connectedMs.replace('{ms}', String(ping.ms ?? 0))}</p>
              )}
              {ping.ok === false && (
                <p className="text-[11px] text-rose-300">{t.gateway.cannotConnect.replace('{error}', String(ping.error ?? ''))}</p>
              )}
              {tunnelBridge?.startTunnel && (
                <div className="space-y-2 border-t border-neutral-800 pt-2">
                  <div className="flex items-center justify-between gap-3">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-neutral-200">
                      <Cloud aria-hidden="true" className="h-4 w-4 text-indigo-400" />{t.gateway.tunnelAutoCloudflare}
                    </span>
                    <button type="button" role="switch" aria-label={t.gateway.tunnelAutoCloudflare}
                      aria-checked={Boolean(tunnelUrl)} disabled={!tunnelReady || tunnelBusy} onClick={toggleTunnel}
                      className="atelier-btn atelier-btn--ghost shrink-0 gap-2 disabled:opacity-50">
                      <span aria-hidden="true" className={`relative h-4 w-7 rounded-full transition-colors ${tunnelUrl ? 'bg-indigo-600' : 'bg-neutral-600'}`}>
                        <span className={`atelier-motion-transition absolute left-0.5 top-0.5 h-3 w-3 rounded-full bg-white transition-transform ${tunnelUrl ? 'translate-x-3' : ''}`} />
                      </span>
                      {tunnelBusy ? (tunnelUrl ? t.gateway.tunnelClosing : t.gateway.tunnelOpening) : tunnelUrl ? t.gateway.tunnelOn : t.gateway.tunnelOff}
                    </button>
                  </div>
                  {tunnelUrl && tunnelUrl !== publicUrl && (
                    <p className="break-all text-[11px] text-neutral-300">
                      {t.gateway.publicShareUrl}{' '}
                      <code className="select-all text-indigo-200">
                        {buildRoomShareUrl(tunnelUrl, undefined, undefined, webPortalUrl)}
                      </code>
                    </p>
                  )}
                  {tunnelError && <p role="alert" className="text-[11px] text-amber-300">{tunnelError}</p>}
                </div>
              )}
              {shareUrl && (
                <div className="space-y-1 rounded-lg border border-neutral-800 bg-neutral-950/60 p-2">
                  <span className="text-[11px] text-neutral-400">{publicUrl ? t.gateway.publicShareUrl : t.gateway.localShareUrl}</span>
                  <div className="flex items-center gap-1">
                    <code className="min-w-0 flex-1 break-all px-2 py-1 text-[11px] text-indigo-200">{shareUrl}</code>
                    <button type="button" onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(shareUrl);
                        setCopied(true);
                        setTimeout(() => setCopied(false), 2000);
                      } catch {
                        setCopied(false);
                      }
                    }} aria-label={t.gateway.copyUrl} title={t.gateway.copyUrl} className="atelier-icon-btn h-7 w-7 shrink-0">
                      {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                    </button>
                    <button type="button" onClick={() => setShowQr((v) => !v)} aria-pressed={showQr}
                      aria-label={t.gateway.showQrCode} title={t.gateway.showQrCodeTooltip} className="atelier-icon-btn h-7 w-7 shrink-0">
                      <QrIcon className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {isLocalTunnel && (
                    <p className="text-[11px] text-emerald-300">
                      {t.gateway.localTunnelDetected}
                    </p>
                  )}
                  {showQr && qr && <img src={qr} alt={t.gateway.qrCodeAlt.replace('{url}', shareUrl)} className="mx-auto mt-1 h-36 w-36 rounded bg-white p-1" />}
                </div>
              )}
            </section>

            {/* What to do */}
            <div role="tablist" aria-label={t.gateway.tabActionAria} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {tabBtn('join', <DoorOpen className="h-5 w-5" />, t.gateway.joinRoom, t.gateway.joinTabDesc)}
              {tabBtn('create', <Plus className="h-5 w-5" />, t.gateway.createRoom, t.gateway.createTabDesc)}
              {tabBtn('create-group', <Folder className="h-5 w-5" />, t.gateway.createGroupRoom, t.gateway.createGroupTabDesc)}
            </div>

            {tab === 'join' ? (
              <section id="gateway-join" role="tabpanel" aria-labelledby="gateway-tab-join" className="atelier-gateway-card space-y-2 rounded-2xl border border-neutral-800 bg-neutral-900/60 p-3">
                <div className="flex items-center gap-2">
                  <label className="relative flex-1">
                    <span className="sr-only">{t.gateway.searchRooms}</span>
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-neutral-500" />
                    <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t.gateway.searchRoomsPlaceholder} className="atelier-field h-9 w-full pl-8 pr-3 text-sm" />
                  </label>
                </div>
                {roomsError ? (
                  <p role="alert" className="rounded-lg border border-rose-800/60 bg-rose-950/30 p-2 text-xs text-rose-200">{roomsError}</p>
                ) : rooms === null ? (
                  <p className="py-6 text-center text-xs text-neutral-500">{t.gateway.loadingRooms}</p>
                ) : filteredRooms.length === 0 ? (
                  <p className="py-6 text-center text-xs text-neutral-400">{rooms.length ? t.gateway.noRoomsMatched : t.gateway.noRoomsCreateFirst}</p>
                ) : (
                  <div className="space-y-2.5">
                    <div role="radiogroup" aria-label={t.gateway.chooseRoomAria} className="max-h-72 space-y-1.5 overflow-y-auto">
                      {roomEntries.map((entry) => {
                        if (entry.kind === 'canvas') return renderRoomButton(entry.canvas);
                        const isGroupCollapsed = collapsedGroups.has(entry.group.id) && !query.trim();
                        return (
                          <div
                            key={`group-${entry.group.id}`}
                            data-canvas-group={entry.group.id}
                            data-collapsed={isGroupCollapsed ? 'true' : 'false'}
                            className="overflow-hidden rounded-xl border border-neutral-800 bg-neutral-950/40"
                          >
                            <button
                              type="button"
                              data-canvas-group-toggle={entry.group.id}
                              aria-expanded={!isGroupCollapsed}
                              aria-label={`${t.canvas.canvasGroup}: ${entry.group.title}`}
                              onClick={() => handleToggleGroup(entry.group.id)}
                              className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-semibold text-indigo-200 transition hover:bg-neutral-800/70"
                            >
                              {isGroupCollapsed ? (
                                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                              ) : (
                                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                              )}
                              {isGroupCollapsed ? (
                                <Folder className="h-4 w-4 shrink-0 text-indigo-400" />
                              ) : (
                                <FolderOpen className="h-4 w-4 shrink-0 text-indigo-400" />
                              )}
                              <span className="min-w-0 flex-1 truncate">{entry.group.title}</span>
                              <span className="rounded bg-neutral-800 px-1.5 py-0.5 text-[10px] tabular-nums text-indigo-300">
                                {entry.canvases.length}
                              </span>
                            </button>
                            {!isGroupCollapsed && (
                              <div className="space-y-1 border-t border-neutral-800/70 p-1.5 pl-4">
                                {entry.canvases.map((r) => renderRoomButton(r, true))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {picked && (
                      <div
                        data-room-preview={picked.id}
                        className="flex items-center gap-3 rounded-xl border border-indigo-500/30 bg-neutral-950/70 p-2.5"
                      >
                        <div className="flex h-24 w-36 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-neutral-800 bg-neutral-900">
                          {pickedPreviewUrl ? (
                            <img
                              src={pickedPreviewUrl}
                              alt=""
                              aria-hidden="true"
                              onError={() => setFailedPreviews((prev) => ({ ...prev, [picked.id]: true }))}
                              className="h-full w-full object-contain"
                            />
                          ) : picked.hasPassword ? (
                            <div className="flex flex-col items-center gap-1 text-amber-300/80">
                              <Lock className="h-5 w-5" />
                              <span className="text-[10px]">{t.gateway.requiresPassword}</span>
                            </div>
                          ) : (
                            <div className="flex flex-col items-center gap-1 text-neutral-500">
                              <Palette className="h-5 w-5" />
                              <span className="text-[10px]">{t.gateway.canvasPreview}</span>
                            </div>
                          )}
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-1.5">
                            <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-300">
                              {t.gateway.canvasPreview}
                            </span>
                            {picked.group && (
                              <span className="truncate rounded bg-neutral-800 px-1.5 py-0.5 text-[10px] text-indigo-200">
                                📁 {picked.group.title}
                              </span>
                            )}
                          </div>
                          <p className="truncate text-sm font-bold text-white">{picked.title}</p>
                          <p className="text-xs text-neutral-400">
                            {picked.width} × {picked.height} px
                            {picked.hasPassword ? ` · ${t.gateway.requiresPassword}` : ''}
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </section>
            ) : tab === 'create-group' ? (
              <section id="gateway-create-group" role="tabpanel" aria-labelledby="gateway-tab-create-group" className="atelier-gateway-card space-y-3 rounded-2xl border border-neutral-800 bg-neutral-900/60 p-3">
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-neutral-200">{t.canvas.canvasGroupName}</span>
                  <input
                    value={groupTitle}
                    onChange={(e) => setGroupTitle(e.target.value)}
                    maxLength={60}
                    disabled={!canCreate}
                    placeholder={t.gateway.groupNamePlaceholder}
                    className="atelier-field h-9 w-full px-3 text-sm disabled:opacity-50"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-neutral-200">{t.gateway.groupFirstCanvasName}</span>
                  <input
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    maxLength={60}
                    disabled={!canCreate}
                    placeholder={groupTitle.trim() ? t.gateway.groupCanvasDefaultTitle.replace('{group}', groupTitle.trim()) : t.gateway.groupCanvasPlaceholder}
                    className="atelier-field h-9 w-full px-3 text-sm disabled:opacity-50"
                  />
                </label>
                <div className="flex items-center justify-between rounded-xl border border-indigo-500/30 bg-indigo-950/25 px-3 py-2 text-xs text-indigo-200">
                  <span>{t.gateway.groupDefaultSize}</span>
                  <span className="font-mono font-bold text-white">{t.gateway.groupDefaultSizeValue}</span>
                </div>
                <div className="space-y-1">
                  <label className="flex items-center gap-2 text-xs text-neutral-200">
                    <input type="checkbox" checked={usePassword} disabled={!canCreate} onChange={(e) => setUsePassword(e.target.checked)} aria-label={t.gateway.password} />
                    {t.gateway.groupPassword}
                  </label>
                  {usePassword && (
                    <div className="relative">
                      <input type={showPassword ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t.gateway.passwordPlaceholder} autoComplete="new-password"
                        aria-label={t.gateway.password} className="atelier-field h-9 w-full px-3 pr-10 text-sm" />
                      <button type="button" onClick={() => setShowPassword((v) => !v)} aria-label={showPassword ? t.gateway.hidePassword : t.gateway.showPassword}
                        className="absolute right-1 top-1/2 flex h-7 w-8 -translate-y-1/2 items-center justify-center rounded text-neutral-400 hover:text-white">
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  )}
                </div>
              </section>
            ) : (
              <section id="gateway-create" role="tabpanel" aria-labelledby="gateway-tab-create" className="atelier-gateway-card space-y-3 rounded-2xl border border-neutral-800 bg-neutral-900/60 p-3">
                {!canCreate && (
                  <div className="flex items-center gap-2 rounded-lg border border-amber-700/60 bg-amber-950/30 p-2 text-xs text-amber-100">
                    <LogIn className="h-4 w-4 shrink-0" />
                    <span className="flex-1">{t.gateway.loginRequiredToCreate}</span>
                    <button type="button" onClick={() => enter({ openLogin: true })} className="rounded-md bg-amber-600 px-2 py-1 font-semibold text-white hover:bg-amber-500">{t.navbar.loginRegister}</button>
                  </div>
                )}
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-neutral-200">{t.gateway.roomName}</span>
                  <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={60} disabled={!canCreate} placeholder={t.gateway.roomNamePlaceholder}
                    className="atelier-field h-9 w-full px-3 text-sm disabled:opacity-50" />
                </label>
                {canvasSizes(t.gateway.canvasSizeHint, 'border-indigo-400 bg-indigo-600 text-white')}
                <fieldset disabled={!canCreate} className="min-w-0">
                  <RoomSettingsFields creating value={settings} onChange={setSettings} />
                </fieldset>
                <div className="space-y-1">
                  <label className="flex items-center gap-2 text-xs text-neutral-200">
                    <input type="checkbox" checked={usePassword} disabled={!canCreate} onChange={(e) => setUsePassword(e.target.checked)} aria-label={t.gateway.password} />
                    {t.gateway.setPasswordHint}
                  </label>
                  {usePassword && (
                    <div className="relative">
                      <input type={showPassword ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t.gateway.passwordPlaceholder} autoComplete="new-password"
                        aria-label={t.gateway.password} className="atelier-field h-9 w-full px-3 pr-10 text-sm" />
                      <button type="button" onClick={() => setShowPassword((v) => !v)} aria-label={showPassword ? t.gateway.hidePassword : t.gateway.showPassword}
                        className="absolute right-1 top-1/2 flex h-7 w-8 -translate-y-1/2 items-center justify-center rounded text-neutral-400 hover:text-white">
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  )}
                </div>
              </section>
            )}


          </>
        )}

        <footer className="mt-auto flex flex-col gap-2 sm:flex-row sm:items-center">
          <label className="flex items-center gap-2 text-[11px] text-neutral-400">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} aria-label={t.gateway.rememberDirectEntry} />
            {t.gateway.rememberDirectEntry}
          </label>
          {gatewayMode === 'offline' ? (
            <button
              type="submit"
              disabled={!validSize}
              className="flex h-11 items-center justify-center gap-2 rounded-xl bg-cyan-600 px-5 text-sm font-bold text-white hover:bg-cyan-500 disabled:opacity-40 sm:ml-auto"
            >
              <Palette className="h-4 w-4" />
              {t.gateway.offlineStartButton}
            </button>
          ) : (
            <button type="submit" disabled={!ready || (tab !== 'join' && !canCreate)}
              className="flex h-11 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 text-sm font-bold text-white hover:bg-indigo-500 disabled:opacity-40 sm:ml-auto">
              {tab === 'join' ? <DoorOpen className="h-4 w-4" /> : tab === 'create-group' ? <Folder className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
              {tab === 'join'
                ? (picked ? t.gateway.joinRoomButton.replace('{title}', picked.title) : t.gateway.selectRoomFirst)
                : tab === 'create-group'
                  ? t.gateway.createGroupAndEnter
                  : t.gateway.createAndEnter}
            </button>
          )}
        </footer>
      </form>
      </div>
      {publicLobbyOpen && (
        <React.Suspense fallback={null}>
          <PublicRoomsLobbyModal isOpen={publicLobbyOpen} onClose={() => setPublicLobbyOpen(false)}
            serverUrl={target || undefined} signalingUrl={getP2PNetworkSettings().signalingUrl}
            currentNickname={lobbyGuest ? nickname : effectiveNickname} isLoggedIn={!lobbyGuest}
            onNicknameChange={name => {
              setNickname(name);
              if (lobbyGuest && name.trim()) setGuestDisplayName(name.trim());
            }}
            onJoinServerRoom={(room, password) => {
              if (room.mode === 'tunnel') {
                if (!room.serverUrl) throw new Error(t.publicLobby.loadFailed);
                setPublicLobbyOpen(false);
                onResolve(room.serverUrl, effectiveNickname, { canvasId: room.id, password });
                return;
              }
              if (!target || connectionError) throw new Error(t.publicLobby.loadFailed);
              setPublicLobbyOpen(false);
              enter({ canvasId: room.id, password });
            }}
            onJoinP2PRoom={async (room, password) => {
              if (!room.roomCode) throw new Error(t.publicLobby.p2pUnavailableHint);
              if (lobbyGuest && effectiveNickname) setGuestDisplayName(effectiveNickname);
              await p2pStarSession.joinRoomByCode({
                roomCode: room.roomCode, userId: user?.id || 'local-artist', displayName: effectiveNickname,
                signalingUrl: room.signalingUrl || getP2PNetworkSettings().signalingUrl,
                roomPassword: password,
              });
              // Signaling connects before the host authenticates and sends the canvas.
              setP2PGatewayOpen(true);
              setPublicLobbyOpen(false);
            }}
          />
        </React.Suspense>
      )}
      {/* Outside the gateway form: the dialog is a form of its own */}
      {primaryDialogOpen && <PrimaryAccountDialog onClose={() => setPrimaryDialogOpen(false)} />}
      <OverlayPresence open={connectGuideOpen}>
        <React.Suspense fallback={null}><ConnectGuideModal onClose={() => setConnectGuideOpen(false)} /></React.Suspense>
      </OverlayPresence>
    </div>
  );
};
