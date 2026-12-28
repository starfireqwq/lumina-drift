/**
 * 純手機免伺服器 WebRTC P2P 一鍵開房／加入面板（v1.5.7 Phase 2.5.1 ～ 2.5.4）
 *
 * - 同 Wi-Fi 快連、跨網信令與離線邀請碼互換
 * - 顯示星狀拓撲人數（2～6 人）、連線狀態與 NAT 穿透診斷建議
 */

import { RoomTags } from './RoomAccessModal';
import { atelierConfirm } from './atelierDialogStore';
import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  KeyRound,
  Link2,
  LogOut,
  QrCode,
  Radio,
  Settings,
  ShieldAlert,
  Smartphone,
  Users,
} from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { useSocket } from '../context/SocketContext';
import { useAuth } from '../context/AuthContext';
import {
  generateRoomCode,
  buildP2PShareUrl,
  normalizeRoomCode,
  parseP2PShareParams,
  probeSignalingServer,
  type SignalingProbeResult,
} from '../engine/p2p/p2pSignalingClient';
import {
  canHostLanSignaling, discoverLanRooms, isLanSignalingUrl, startLanSignaling,
  stopLanSignaling, type LanDiscoveredRoom,
} from '../engine/p2p/lanSignalingBridge';
import { signalingFailureText } from './p2pFailureText';
import type { CanvasModel, LayerModel } from '@atelier/shared';
import {
  getEffectiveSignalingUrl,
  getP2PNetworkSettings,
  OFFICIAL_SIGNALING_URL,
  prefersInviteCode,
  setP2PNetworkSettings,
} from '../engine/p2p/p2pSettings';

type EnsuredHostCanvas = boolean | { canvas: CanvasModel; layers: LayerModel[] } | null;

interface P2PRoomPanelProps {
  /** 是否已在畫布內（開房需先有畫布；若在 Gateway 可先點回調自動建本機畫布再開房） */
  hasActiveCanvas: boolean;
  onEnsureCanvasForHost?: () => Promise<EnsuredHostCanvas>;
  /** Gateway 建房完成後（6 碼連線成功或離線應答碼驗證成功）進入該畫布 */
  onHostCanvasReady?: (canvasId: string) => void;
  onRoomEntered?: () => void;
  onOpenTurnSettings?: () => void;
  compact?: boolean;
}

export const P2PRoomPanel: React.FC<P2PRoomPanelProps> = ({
  hasActiveCanvas,
  onEnsureCanvasForHost,
  onHostCanvasReady,
  onRoomEntered,
  onOpenTurnSettings,
  compact = false,
}) => {
  const { t } = useI18n();
  const { user } = useAuth();
  const { p2pStarSession, p2pRoom } = useSocket();

  const [shared] = useState(() => typeof window === 'undefined' ? null : parseP2PShareParams(window.location.search));
  const nativeLan = canHostLanSignaling();
  const sharedLan = isLanSignalingUrl(shared?.signalingUrl ?? '');
  const [track, setTrack] = useState<'lan' | 'signaling' | 'offline'>(() =>
    sharedLan ? 'lan' : shared?.roomCode ? 'signaling' : prefersInviteCode() ? 'offline' : nativeLan ? 'lan' : 'signaling'
  );
  const signalingFailure = signalingFailureText(p2pRoom.natDiagnosis?.code, t);
  useEffect(() => {
    if (p2pRoom.natDiagnosis && !isLanSignalingUrl(p2pRoom.signalingUrl) && prefersInviteCode()) setTrack('offline');
  }, [p2pRoom.natDiagnosis, p2pRoom.signalingUrl]);
  const [signalingUrl, setSignalingUrl] = useState(() =>
    (!sharedLan && shared?.signalingUrl) || getP2PNetworkSettings().signalingUrl
  );
  const [lanUrl, setLanUrl] = useState(sharedLan ? shared?.signalingUrl ?? '' : '');
  const [nearby, setNearby] = useState<LanDiscoveredRoom[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scanId, setScanId] = useState(0);
  useEffect(() => {
    if (track !== 'lan' || !nativeLan || p2pRoom.active) return;
    let current = true;
    setScanning(true);
    setNearby([]);
    void discoverLanRooms().then(rooms => {
      if (current) {
        setNearby(rooms);
        setScanning(false);
      }
    });
    return () => { current = false; };
  }, [track, nativeLan, p2pRoom.active, scanId]);
  const [pendingHostCanvasId, setPendingHostCanvasId] = useState<string | null>(null);
  const [joinCode, setJoinCode] = useState(shared?.roomCode ?? '');

  // 離線 SDP 邀請碼／應答碼狀態
  const [hostOfferCode, setHostOfferCode] = useState('');
  const [hostAnswerInput, setHostAnswerInput] = useState('');
  const [guestOfferInput, setGuestOfferInput] = useState('');
  const [guestAnswerCode, setGuestAnswerCode] = useState('');

  const [roomTitle, setRoomTitle] = useState('');
  const [roomPassword, setRoomPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [removePassword, setRemovePassword] = useState(false);
  const [joinPassword, setJoinPassword] = useState('');
  const [defaultGuestRole, setDefaultGuestRole] = useState<'editor' | 'viewer'>('editor');
  const [publishToLobby, setPublishToLobby] = useState(false);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const p = t.publicLobby;
  const lanRoom = p2pRoom.mode === 'signaling' && isLanSignalingUrl(p2pRoom.signalingUrl);
  const hosting = p2pRoom.active && p2pRoom.role === 'host';
  useEffect(() => {
    // Restore saved settings on panel reopen without overwriting edits on presence changes.
    const current = p2pStarSession.getSnapshot();
    setRoomPassword('');
    setShowPassword(false);
    setRemovePassword(false);
    setJoinPassword('');
    if (hosting) {
      setRoomTitle(current.roomTitle);
      setDefaultGuestRole(current.defaultGuestRole);
      setSelectedTags(current.publicTags);
    } else {
      setPublishToLobby(false);
    }
  }, [hosting, p2pRoom.localPeerId, p2pStarSession]);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [probingSignaling, setProbingSignaling] = useState(false);
  const [probeResult, setProbeResult] = useState<SignalingProbeResult | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [qrPayload, setQrPayload] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');

  useEffect(() => {
    setQrDataUrl('');
    if (!qrPayload) return;
    let active = true;
    void import('qrcode')
      .then(({ default: QRCode }) => QRCode.toDataURL(qrPayload, { margin: 1, width: 196 }))
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [qrPayload]);

  const userId = user?.id || 'local-artist';
  const displayName = user?.displayName || 'Painter';

  const copyText = async (text: string, key: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const saveCrossNetworkUrl = (val: string) => {
    if (!val.split(/[\s,]+/).some(isLanSignalingUrl)) {
      setP2PNetworkSettings({ signalingUrl: val.trim() });
    }
  };

  const handleTestSignaling = async () => {
    const targetUrl = getEffectiveSignalingUrl(signalingUrl);
    if (!targetUrl) {
      setLocalError(t.p2p.signalingMissingWarn);
      return;
    }
    setLocalError(null);
    setProbingSignaling(true);
    setProbeResult(null);
    try {
      const res = await probeSignalingServer(targetUrl, 6000);
      setProbeResult(res);
    } finally {
      setProbingSignaling(false);
    }
  };

  const handleCreateRoom = async () => {
    setLocalError(null);
    const customSignaling = signalingUrl.trim();
    const effectiveSignaling = getEffectiveSignalingUrl(customSignaling);
    if (track === 'signaling' && !effectiveSignaling) {
      setLocalError(t.p2p.signalingMissingWarn);
      return;
    }
    setBusy(true);
    let lanCode: string | undefined;
    try {
      let ensuredCanvas: CanvasModel | undefined;
      let ensuredLayers: LayerModel[] | undefined;
      if (!hasActiveCanvas) {
        if (onEnsureCanvasForHost) {
          const ensured = await onEnsureCanvasForHost();
          if (!ensured) {
            setLocalError(t.p2p.needCanvasFirst);
            return;
          }
          if (typeof ensured === 'object') {
            ensuredCanvas = ensured.canvas;
            ensuredLayers = ensured.layers;
          }
        } else {
          setLocalError(t.p2p.needCanvasFirst);
          return;
        }
      }
      let hostUrl = customSignaling;
      if (track === 'lan') {
        lanCode = generateRoomCode();
        const status = await startLanSignaling({
          roomCode: lanCode, title: roomTitle.trim() || ensuredCanvas?.title || displayName,
          hostName: displayName, onlineCount: 1, maxMembers: 6, hasPassword: Boolean(roomPassword),
        });
        if (!status.running || !status.primaryUrl || !isLanSignalingUrl(status.primaryUrl)) {
          throw new Error(t.p2p.lanStartFailed);
        }
        hostUrl = status.primaryUrl;
      } else if (track === 'signaling') {
        saveCrossNetworkUrl(customSignaling);
      }
      await p2pStarSession.createHostRoom({
        userId,
        displayName,
        mode: track === 'lan' ? 'signaling' : track,
        roomCode: lanCode,
        signalingUrl: hostUrl,
        initialCanvas: ensuredCanvas,
        roomTitle: roomTitle.trim() || ensuredCanvas?.title,
        roomPassword: roomPassword || undefined,
        defaultGuestRole,
        publicListing: track === 'lan' ? { enabled: false, tags: [] }
          : { enabled: track === 'signaling' && publishToLobby, tags: selectedTags },
        initialLayers: ensuredLayers,
      });
      lanCode = undefined;
      if (track === 'offline') {
        const { offerCode } = await p2pStarSession.createOfflineOfferForGuest();
        setHostOfferCode(offerCode);
        if (ensuredCanvas) {
          setPendingHostCanvasId(ensuredCanvas.id);
        }
      } else if (ensuredCanvas) {
        onHostCanvasReady?.(ensuredCanvas.id);
      }
    } catch (err: any) {
      if (lanCode) {
        const current = p2pStarSession.getSnapshot();
        if (current.role === 'host' && current.roomCode === lanCode) await p2pStarSession.leaveRoom();
        else await stopLanSignaling();
        setLocalError(t.p2p.lanStartFailed);
      } else if (!signalingFailureText(p2pStarSession.getSnapshot().natDiagnosis?.code, t)) {
        setLocalError(err?.message || p.actionFailed);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleJoinByCode = async (room?: LanDiscoveredRoom) => {
    setLocalError(null);
    const norm = normalizeRoomCode(room?.roomCode ?? joinCode);
    if (norm.length !== 6) {
      setLocalError(t.p2p.roomCodePlaceholder);
      return;
    }
    const customSignaling = track === 'lan' ? room?.signalingUrl ?? lanUrl.trim() : signalingUrl.trim();
    if (track === 'lan' && !isLanSignalingUrl(customSignaling)) {
      setLocalError(t.p2p.lanInvalidAddress);
      return;
    }
    if (!getEffectiveSignalingUrl(customSignaling)) {
      setLocalError(t.p2p.signalingMissingWarn);
      return;
    }
    setBusy(true);
    try {
      if (track === 'signaling') saveCrossNetworkUrl(customSignaling);
      await p2pStarSession.joinRoomByCode({
        roomCode: norm,
        roomPassword: joinPassword || undefined,
        userId,
        displayName,
        signalingUrl: customSignaling,
      });
      onRoomEntered?.();
    } catch (err: any) {
      const current = p2pStarSession.getSnapshot();
      if (track === 'lan') {
        if (current.role === 'guest' && current.roomCode === norm && current.signalingUrl === customSignaling) {
          await p2pStarSession.leaveRoom();
        }
        setLocalError(t.p2p.lanJoinFailed);
      } else if (!signalingFailureText(current.natDiagnosis?.code, t)) {
        setLocalError(err?.message || p.actionFailed);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateNextOffer = async () => {
    setLocalError(null);
    setBusy(true);
    try {
      const { offerCode } = await p2pStarSession.createOfflineOfferForGuest();
      setHostOfferCode(offerCode);
      setHostAnswerInput('');
    } catch (err: any) {
      setLocalError(err?.message || '產生邀請碼失敗');
    } finally {
      setBusy(false);
    }
  };

  const handleAcceptOfflineAnswer = async () => {
    if (hostAnswerInput.trim().startsWith('LD1O:')) {
      setLocalError(t.p2p.offlineWrongCodeHost);
      return;
    }
    setLocalError(null);
    setBusy(true);
    try {
      await p2pStarSession.acceptOfflineAnswer(hostAnswerInput);
      setHostAnswerInput('');
      setHostOfferCode('');
      if (pendingHostCanvasId) {
        const cid = pendingHostCanvasId;
        setPendingHostCanvasId(null);
        onHostCanvasReady?.(cid);
      }
    } catch (err: any) {
      setLocalError(err?.message || '應答碼無效或已過期');
    } finally {
      setBusy(false);
    }
  };

  const handleGuestJoinOffline = async () => {
    if (guestOfferInput.trim().startsWith('LD1A:')) {
      setLocalError(t.p2p.offlineWrongCodeGuest);
      return;
    }
    setLocalError(null);
    setBusy(true);
    try {
      const { answerCode } = await p2pStarSession.joinOfflineByOffer({
        offerCode: guestOfferInput,
        roomPassword: joinPassword || undefined,
        userId,
        displayName,
      });
      setGuestAnswerCode(answerCode);
    } catch (err: any) {
      setLocalError(err?.message || '邀請碼格式無效');
    } finally {
      setBusy(false);
    }
  };

  const saveHostSettings = async () => {
    await p2pStarSession.updateHostRoomSettings({
      roomTitle, defaultGuestRole, publicTags: selectedTags,
      roomPassword: removePassword ? null : roomPassword || undefined,
    });
    setRoomTitle(p2pStarSession.getSnapshot().roomTitle);
    setRoomPassword('');
    setShowPassword(false);
    setRemovePassword(false);
  };
  const hostAction = async (task: () => Promise<void>) => {
    setLocalError(null);
    setBusy(true);
    try { await task(); } catch { setLocalError(p.actionFailed); }
    finally { setBusy(false); }
  };
  const field = 'atelier-field min-w-0 w-full p-2 text-xs';
  const button = 'rounded-lg border border-cyan-700 px-2 py-1.5 text-xs hover:bg-cyan-900 disabled:opacity-50';
  const hostFields = (
    <fieldset disabled={busy} className="min-w-0 space-y-2 text-xs">
      <label className="block">{p.p2pRoomNameLabel}
        <input className={field} value={roomTitle} maxLength={60} placeholder={p.p2pRoomNamePlaceholder}
          onChange={e => setRoomTitle(e.target.value)} />
      </label>
      {hosting && p2pRoom.hasPassword && (
        <label className="block"><input type="checkbox" checked={!removePassword}
          onChange={e => setRemovePassword(!e.target.checked)} /> {p.passwordToggleLabel}</label>
      )}
      {!removePassword && <div>
        <label className="block">{p.p2pPasswordLabel}
          <input type={showPassword ? 'text' : 'password'} autoComplete="new-password" className={field}
            value={roomPassword} onChange={e => setRoomPassword(e.target.value)}
            placeholder={hosting && p2pRoom.hasPassword ? t.canvas.roomAccessPasswordKeepHint : p.p2pPasswordPlaceholder} />
        </label>
        <button type="button" className="py-1 text-cyan-200" onClick={() => setShowPassword(v => !v)}>
          {showPassword ? t.gateway.hidePassword : t.gateway.showPassword}
        </button>
      </div>}
      <fieldset className="flex min-w-0 flex-wrap gap-2">
        <legend>{p.defaultRoleLabel}</legend>
        {(['editor', 'viewer'] as const).map(role => (
          <button type="button" key={role} className={button + (defaultGuestRole === role ? ' bg-cyan-800' : '')}
            aria-pressed={defaultGuestRole === role} onClick={() => setDefaultGuestRole(role)}>
            {role === 'editor' ? p.defaultRoleEditor : p.defaultRoleViewer}
          </button>
        ))}
      </fieldset>
      {hosting && !lanRoom && p2pRoom.mode === 'signaling' && <RoomTags tags={selectedTags} onChange={setSelectedTags} />}
      {hosting && <button type="button" className={button} onClick={() => void hostAction(saveHostSettings)}>{t.common.save}</button>}
    </fieldset>
  );
  const joinPasswordField = (
    <input className={field} type="password" autoComplete="current-password" value={joinPassword}
      placeholder={p.p2pJoinPasswordPlaceholder} aria-label={p.p2pJoinPasswordPlaceholder}
      onChange={e => setJoinPassword(e.target.value)} />
  );

  const activeSignalingForShare = (p2pRoom.signalingUrl || signalingUrl.trim()).trim();
  const shareUrl = p2pRoom.roomCode
    ? buildP2PShareUrl(
        p2pRoom.roomCode,
        activeSignalingForShare && activeSignalingForShare !== OFFICIAL_SIGNALING_URL
          ? activeSignalingForShare
          : undefined
      )
    : '';

  return (
    <div
      data-testid="p2p-room-panel"
      onKeyDown={e => {
        // This panel can be embedded inside the gateway's server form.
        if (e.key === 'Enter' && e.target instanceof HTMLInputElement && !e.nativeEvent.isComposing) {
          e.preventDefault();
        }
      }}
      className={`flex flex-col gap-3 rounded-2xl border border-cyan-500/35 bg-cyan-950/20 ${compact ? 'p-3' : 'p-4'}`}
    >
      {/* 標題列 */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="rounded-lg border border-cyan-400/30 bg-cyan-500/20 p-1.5 text-cyan-300">
            <Smartphone className="h-4 w-4" />
          </div>
          <div>
            <h4 className="text-xs font-bold text-cyan-100">{t.p2p.title}</h4>
            <p className="text-[11px] text-neutral-400">{t.p2p.subtitle}</p>
          </div>
        </div>
        {onOpenTurnSettings && (
          <button
            type="button"
            onClick={onOpenTurnSettings}
            title={t.p2p.openTurnSettings}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-neutral-700 bg-neutral-900 px-2 py-1 text-[11px] text-neutral-300 hover:border-cyan-400/50 hover:text-white"
          >
            <Settings className="h-3 w-3" />
            <span>{t.p2p.advancedSettingsBtn}</span>
          </button>
        )}
      </div>

      <div className="space-y-1 rounded-xl border border-cyan-500/25 bg-cyan-950/40 px-3 py-2 text-[11px] leading-relaxed">
        <p className="font-semibold text-cyan-100">{t.p2p.quickGuideTitle}</p>
        <p className="text-neutral-300">{t.p2p.quickGuideNoSameWifi}</p>
      </div>

      {p2pRoom.kickedReason && (
        <div role="alert" className="flex items-center justify-between gap-2 rounded-lg bg-rose-950 p-2 text-xs text-rose-100">
          {p2pRoom.kickedReason.reason === 'password_invalid' ? p.p2pKickedPasswordError
            : p2pRoom.kickedReason.reason === 'banned' ? p.p2pKickedBannedError : p.p2pKickedNotice}
          <button type="button" className={button} onClick={() => p2pStarSession.clearKickedReason()}>{t.common.close}</button>
        </div>
      )}
      {p2pRoom.active && (
        <div className="space-y-2 text-xs [overflow-wrap:anywhere]">
          <strong>{p2pRoom.roomTitle}</strong>
          {p2pRoom.hasPassword && <span className="ml-2 rounded bg-amber-950 px-2 py-1 text-amber-200">{p.passwordBadge}</span>}
          {p2pRoom.role === 'guest' && p2pRoom.myPermission === 'viewer' && (
            <p role="status" className="rounded-lg bg-amber-950 p-2 text-amber-200">{p.p2pViewerNotice}</p>
          )}
          {hosting && <>
            {hostFields}
            {p2pRoom.members.filter(m => m.connected && m.role === 'guest').map(m => (
              <div key={m.peerId} className="flex flex-wrap items-center gap-2 border-t border-neutral-700 pt-2">
                <strong>{m.displayName}</strong>
                <span className="rounded bg-neutral-800 px-2 py-1">{m.permission === 'viewer' ? p.viewerOnlyBadge : p.canDrawBadge}</span>
                <button type="button" disabled={busy} className={button}
                  onClick={() => p2pStarSession.setMemberPermission(m.peerId, m.permission === 'viewer' ? 'editor' : 'viewer')}>
                  {m.permission === 'viewer' ? p.restoreEditorBtn : p.setReadOnlyBtn}
                </button>
                <button type="button" disabled={busy} className={button}
                  onClick={() => void hostAction(() => p2pStarSession.kickMember(m.peerId, false))}>{p.p2pKickOnlyBtn}</button>
                <button type="button" disabled={busy} className={button + ' text-rose-300'} onClick={async () => {
                  if (await atelierConfirm(p.kickBanConfirm.replace('{name}', () => m.displayName), { tone: 'danger' })) {
                    void hostAction(() => p2pStarSession.kickMember(m.peerId, true));
                  }
                }}>{p.kickBanBtn}</button>
              </div>
            ))}
            {p2pRoom.bannedMembers.length > 0 && <section className="space-y-1">
              <h5>{p.bannedSectionTitle}</h5>
              {p2pRoom.bannedMembers.map(m => (
                <div className="flex flex-wrap items-center justify-between gap-2" key={m.peerId}>
                  {m.displayName}
                  <button type="button" className={button} onClick={() => p2pStarSession.unbanMember(m.userId)}>{p.unbanBtn}</button>
                </div>
              ))}
            </section>}
          </>}
        </div>
      )}
      {/* 已連線狀態卡 */}
      {hosting && lanRoom && (
        <div className="break-all text-xs text-cyan-200">
          {t.p2p.lanAddressLabel} <code>{p2pRoom.signalingUrl}</code>
          <p className="mt-1 text-emerald-300">{t.p2p.lanOfflineReadyBadge}</p>
        </div>
      )}
      {hosting && !lanRoom && p2pRoom.mode === 'signaling' && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded bg-cyan-950 px-2 py-1 text-cyan-200">
            {p2pRoom.publicListed ? p.p2pPublishedBadge : p.visibilityUnlisted}
          </span>
          <button type="button" disabled={busy} className="rounded border border-cyan-700 px-2 py-1.5"
            onClick={async () => {
              setBusy(true);
              setLocalError(null);
              try {
                if (!p2pRoom.publicListed) await saveHostSettings();
                const ok = await p2pStarSession.setPublicListing(!p2pRoom.publicListed);
                if (!ok) setLocalError(p.p2pPublishFailed);
              } catch { setLocalError(p.p2pPublishFailed); }
              finally { setBusy(false); }
            }}>{p2pRoom.publicListed ? p.p2pUnlistBtn : p.p2pPublishBtn}</button>
          <p className="w-full text-neutral-400">{p.p2pHostLeaveHint}</p>
        </div>
      )}
      {p2pRoom.active && (
        <div className="space-y-2 rounded-xl border border-cyan-500/30 bg-neutral-950/70 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-md bg-cyan-500/20 px-2 py-0.5 text-[11px] font-bold text-cyan-200">
                <Radio className="h-3 w-3 animate-pulse" />
                {p2pRoom.role === 'host' ? t.p2p.badgeHost : t.p2p.badgeGuest}
              </span>
              <span className="font-mono text-sm font-bold tracking-widest text-white">
                {p2pRoom.roomCode}
              </span>
              <span className="inline-flex items-center gap-1 text-[11px] text-neutral-400">
                <Users className="h-3 w-3" />
                {t.p2p.membersCount
                  .replace('{count}', String(Math.max(1, p2pRoom.members.length)))
                  .replace('{max}', String(p2pRoom.maxMembers))}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void p2pStarSession.leaveRoom()}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/25"
            >
              <LogOut className="h-3 w-3" />
              <span>{t.p2p.leaveRoomBtn}</span>
            </button>
          </div>

          {p2pRoom.role === 'host' && p2pRoom.mode === 'signaling' && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <button
                type="button"
                onClick={() => void copyText(p2pRoom.roomCode, 'code')}
                className="inline-flex items-center gap-1 rounded-lg bg-neutral-800 px-2.5 py-1.5 text-[11px] font-medium text-neutral-100 hover:bg-neutral-700"
              >
                {copiedKey === 'code' ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copiedKey === 'code' ? t.p2p.copied : t.p2p.copyRoomCode}</span>
              </button>
              <button
                type="button"
                onClick={() => void copyText(shareUrl, 'link')}
                className="inline-flex items-center gap-1 rounded-lg bg-neutral-800 px-2.5 py-1.5 text-[11px] font-medium text-neutral-100 hover:bg-neutral-700"
              >
                {copiedKey === 'link' ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Link2 className="h-3.5 w-3.5" />}
                <span>{copiedKey === 'link' ? t.p2p.copied : t.p2p.copyShareLink}</span>
              </button>
              <button
                type="button"
                onClick={() => setQrPayload((prev) => (prev === shareUrl ? null : shareUrl))}
                className="inline-flex items-center gap-1 rounded-lg bg-neutral-800 px-2.5 py-1.5 text-[11px] font-medium text-neutral-100 hover:bg-neutral-700"
              >
                <QrCode className="h-3.5 w-3.5" />
                <span>{t.p2p.showQr}</span>
              </button>
            </div>
          )}

          {p2pRoom.mode === 'offline' && (
            <p className="rounded-lg bg-cyan-950/50 px-2.5 py-2 text-[11px] leading-relaxed text-cyan-100">
              {t.p2p.offlineFlowSummary}
            </p>
          )}

          {/* 房主離線模式：持續產生邀請碼給更多朋友（最多 6 人星狀拓撲） */}
          {p2pRoom.role === 'host' && p2pRoom.mode === 'offline' && (
            <div className="space-y-2 border-t border-neutral-800 pt-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-cyan-200">{t.p2p.offlineHostStep1}</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleGenerateNextOffer()}
                  className="rounded-lg bg-cyan-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-cyan-500 disabled:opacity-50"
                >
                  {t.p2p.offlineHostGenerateOffer}
                </button>
              </div>
              {hostOfferCode && (
                <div className="space-y-1.5">
                  <textarea
                    readOnly
                    rows={2}
                    value={hostOfferCode}
                    placeholder={t.p2p.offlineHostOfferPlaceholder}
                    className="w-full rounded-lg border border-neutral-700 bg-neutral-900 p-2 font-mono text-[10px] text-cyan-200"
                  />
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => void copyText(hostOfferCode, 'offer')}
                      className="inline-flex items-center gap-1 rounded-lg bg-neutral-800 px-2.5 py-1 text-[11px] text-neutral-100 hover:bg-neutral-700"
                    >
                      {copiedKey === 'offer' ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                      <span>{copiedKey === 'offer' ? t.p2p.copied : t.common.copy}</span>
                    </button>
                    {hostOfferCode.length <= 2200 && (
                      <button
                        type="button"
                        onClick={() => setQrPayload((prev) => (prev === hostOfferCode ? null : hostOfferCode))}
                        className="inline-flex items-center gap-1 rounded-lg bg-neutral-800 px-2.5 py-1 text-[11px] text-neutral-100 hover:bg-neutral-700"
                      >
                        <QrCode className="h-3 w-3" />
                        <span>{t.p2p.showQr}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="space-y-1.5 pt-1">
                <span className="block text-[11px] font-semibold text-neutral-300">{t.p2p.offlineHostStep2}</span>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={hostAnswerInput}
                    onChange={(e) => setHostAnswerInput(e.target.value)}
                    placeholder={t.p2p.offlineHostAnswerPlaceholder}
                    className="min-w-0 flex-1 rounded-lg border border-neutral-700 bg-neutral-900 px-2.5 py-1.5 font-mono text-[11px] text-neutral-100 outline-none focus:border-cyan-400"
                  />
                  <button
                    type="button"
                    disabled={busy || !hostAnswerInput.trim()}
                    onClick={() => void handleAcceptOfflineAnswer()}
                    className="shrink-0 rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-500 disabled:opacity-40"
                  >
                    {t.p2p.offlineHostAcceptAnswer}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 成員離線模式：顯示要回傳給房主的應答碼 */}
          {p2pRoom.role === 'guest' && p2pRoom.mode === 'offline' && guestAnswerCode && p2pRoom.status !== 'connected' && (
            <div className="space-y-1.5 border-t border-neutral-800 pt-2">
              <span className="block text-[11px] font-semibold text-emerald-300">{t.p2p.offlineGuestStep2}</span>
              <textarea
                readOnly
                rows={2}
                value={guestAnswerCode}
                placeholder={t.p2p.offlineGuestAnswerPlaceholder}
                className="w-full rounded-lg border border-neutral-700 bg-neutral-900 p-2 font-mono text-[10px] text-emerald-200"
              />
              <button
                type="button"
                onClick={() => void copyText(guestAnswerCode, 'answer')}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-emerald-500"
              >
                {copiedKey === 'answer' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                <span>{copiedKey === 'answer' ? t.p2p.copied : t.common.copy}</span>
              </button>
            </div>
          )}

          {qrPayload && qrDataUrl && (
            <div className="flex justify-center pt-1">
              <img src={qrDataUrl} alt="P2P QR Code" className="h-44 w-44 rounded-lg bg-white p-1.5 shadow" />
            </div>
          )}
        </div>
      )}

      {/* 未開房／未加入時的操作分頁 */}
      {!p2pRoom.active && (
        <>
          <div className="grid grid-cols-3 gap-1 rounded-xl border border-neutral-800 bg-neutral-950/70 p-1">
            {(['lan', 'signaling', 'offline'] as const).map(mode => (
              <button key={mode} type="button" disabled={busy} aria-pressed={track === mode}
                onClick={() => { setTrack(mode); setLocalError(null); }}
                className={`min-w-0 whitespace-pre-line break-keep rounded-lg px-1 py-2 text-[11px] font-bold transition sm:text-xs ${
                  track === mode ? 'bg-cyan-600 text-white' : 'text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200'
                }`}>
                {mode === 'lan' ? t.p2p.modeLanTab : mode === 'signaling' ? t.p2p.modeSignalingTab : t.p2p.modeOfflineTab}
              </button>
            ))}
          </div>

          {(track !== 'lan' || nativeLan) && hostFields}
          {track === 'lan' ? (
            <div className="min-w-0 space-y-2 text-xs leading-relaxed text-neutral-300">
              {nativeLan ? <>
                <p>{t.p2p.lanHostDesc}</p>
                <button type="button" data-testid="p2p-lan-create-btn" className={button + ' w-full bg-cyan-900'}
                  disabled={busy} onClick={() => void handleCreateRoom()}>{t.p2p.lanHostBtn}</button>
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <strong>{t.p2p.lanNearbyTitle}</strong>
                  <button type="button" data-testid="p2p-lan-scan-btn" className={button}
                    disabled={scanning || busy} onClick={() => setScanId(id => id + 1)}>
                    {scanning ? t.p2p.lanScanning : t.p2p.lanScanBtn}
                  </button>
                </div>
                {!scanning && !nearby.length && <p>{t.p2p.lanNearbyEmpty}</p>}
              </> : <p>{t.p2p.lanWebHostNote}</p>}
              {!nativeLan && typeof location !== 'undefined' && location.protocol === 'https:' ? (
                <p className="text-amber-200">{t.p2p.lanHttpsNote}</p>
              ) : <>
                {joinPasswordField}
                {nearby.map(room => (
                  <div key={room.signalingUrl + room.roomCode} className="flex items-center gap-2 rounded-xl bg-neutral-900 p-2">
                    <div className="min-w-0 flex-1 break-all">
                      <strong>{room.title}</strong> · {room.hostName}
                      <p><code>{room.roomCode}</code> · {room.onlineCount}/{room.maxMembers} {room.hasPassword && p.passwordBadge}</p>
                    </div>
                    <button type="button" data-testid="p2p-lan-join-btn" className={button + ' shrink-0'}
                      disabled={busy} onClick={() => void handleJoinByCode(room)}>{t.p2p.lanJoinBtn}</button>
                  </div>
                ))}
                <label className="block">{t.p2p.lanAddressLabel}
                  <input type="url" className={field} value={lanUrl} placeholder="http://192.168.1.2:8765"
                    onChange={e => setLanUrl(e.target.value)} />
                </label>
                <div className="flex gap-2">
                  <input className={field} maxLength={6} value={joinCode} placeholder={t.p2p.roomCodePlaceholder}
                    onChange={e => setJoinCode(normalizeRoomCode(e.target.value))} />
                  <button type="button" className={button + ' shrink-0'} disabled={busy || joinCode.length !== 6}
                    onClick={() => void handleJoinByCode()}>{t.p2p.lanJoinBtn}</button>
                </div>
              </>}
            </div>
          ) : track === 'signaling' ? (
            <div className="space-y-2.5">
              <fieldset disabled={busy} className="min-w-0 space-y-1 text-xs">
                <label><input type="checkbox" checked={publishToLobby} onChange={e => setPublishToLobby(e.target.checked)} /> {p.p2pPublishToggle}</label>
                {publishToLobby && <>
                  <p className="text-neutral-400">{p.p2pPublishHint}</p>
                  <RoomTags tags={selectedTags} onChange={setSelectedTags} />
                </>}
              </fieldset>
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-neutral-300">
                  {t.p2p.signalingUrlLabel}
                </label>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={signalingUrl}
                    onChange={e => { setSignalingUrl(e.target.value); setProbeResult(null); }}
                    onBlur={e => saveCrossNetworkUrl(e.target.value)}
                    placeholder={t.p2p.signalingUrlPlaceholder}
                    className="min-w-0 flex-1 rounded-xl border border-neutral-700 bg-neutral-900 px-3 py-1.5 font-mono text-xs text-neutral-100 outline-none focus:border-cyan-400"
                  />
                  <button
                    type="button"
                    data-testid="p2p-test-signaling-btn"
                    disabled={probingSignaling || busy}
                    onClick={() => void handleTestSignaling()}
                    className="shrink-0 rounded-xl border border-neutral-700 bg-neutral-800 px-2.5 py-1.5 text-[11px] font-medium text-neutral-200 transition hover:border-cyan-400/60 hover:text-white disabled:opacity-50"
                  >
                    {probingSignaling ? t.p2p.testingSignaling : t.p2p.testSignalingBtn}
                  </button>
                </div>
                {probeResult && (
                  <p
                    data-testid="p2p-signaling-probe-result"
                    className={`text-[10px] font-medium ${probeResult.ok ? 'text-emerald-300' : 'text-amber-300'}`}
                  >
                    {probeResult.ok
                      ? t.p2p.signalingProbeOk.replace('{ms}', String(probeResult.latencyMs))
                      : t.p2p.signalingProbeFail.replace('{reason}', probeResult.error || 'Error')}
                  </p>
                )}
                <p className="text-[10px] leading-relaxed text-neutral-400">{t.p2p.signalingUrlHint}</p>
                <p className="break-words text-[11px] leading-relaxed text-cyan-200">{t.p2p.lanCustomDomainHint}</p>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCreateRoom()}
                  className="flex items-center justify-center gap-1.5 rounded-xl bg-cyan-600 px-3 py-2 text-xs font-bold text-white transition hover:bg-cyan-500 disabled:opacity-50"
                >
                  <Radio className="h-3.5 w-3.5" />
                  <span>{t.p2p.createRoomBtn}</span>
                </button>

                <div className="min-w-0 space-y-2">
                  {joinPasswordField}
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      maxLength={6}
                      value={joinCode}
                      onChange={(e) => setJoinCode(normalizeRoomCode(e.target.value))}
                      placeholder={t.p2p.roomCodePlaceholder}
                      className="min-w-0 flex-1 rounded-xl border border-neutral-700 bg-neutral-900 px-2.5 py-1.5 font-mono text-xs uppercase tracking-widest text-white outline-none focus:border-cyan-400"
                    />
                    <button
                      type="button"
                      disabled={busy || joinCode.length !== 6}
                      onClick={() => void handleJoinByCode()}
                      className="shrink-0 rounded-xl border border-cyan-400/50 bg-cyan-500/20 px-3 py-1.5 text-xs font-bold text-cyan-100 hover:bg-cyan-500/30 disabled:opacity-40"
                    >
                      {t.p2p.joinRoomBtn}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <p className="rounded-lg bg-cyan-950/50 px-2.5 py-2 text-[11px] leading-relaxed text-cyan-100">
                {t.p2p.offlineFlowSummary}
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleCreateRoom()}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-cyan-600 px-3 py-2 text-xs font-bold text-white transition hover:bg-cyan-500 disabled:opacity-50"
              >
                <Radio className="h-3.5 w-3.5" />
                <span>{t.p2p.createRoomBtn}（{t.p2p.offlineHostGenerateOffer}）</span>
              </button>

              <div className="space-y-1.5 rounded-xl border border-neutral-800 bg-neutral-950/50 p-2.5">
                <span className="block text-[11px] font-semibold text-neutral-300">{t.p2p.offlineGuestStep1}</span>
                {joinPasswordField}
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={guestOfferInput}
                    onChange={(e) => setGuestOfferInput(e.target.value)}
                    placeholder={t.p2p.offlineGuestOfferPlaceholder}
                    className="min-w-0 flex-1 rounded-lg border border-neutral-700 bg-neutral-900 px-2.5 py-1.5 font-mono text-[11px] text-neutral-100 outline-none focus:border-cyan-400"
                  />
                  <button
                    type="button"
                    disabled={busy || !guestOfferInput.trim()}
                    onClick={() => void handleGuestJoinOffline()}
                    className="shrink-0 rounded-lg border border-emerald-400/50 bg-emerald-500/20 px-3 py-1.5 text-[11px] font-bold text-emerald-100 hover:bg-emerald-500/30 disabled:opacity-40"
                  >
                    {t.p2p.offlineGuestGenAnswer}
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {(localError || p2pRoom.errorMessage) && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-[11px] text-rose-200">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
          <div className="min-w-0 space-y-1.5">
            <p>{signalingFailure ? `${signalingFailure.title}：${signalingFailure.advice}` : localError || p2pRoom.errorMessage}</p>
            {signalingFailure && (
              <button
                type="button"
                onClick={() => {
                  setLocalError(null);
                  void p2pStarSession.leaveRoom().then(() => setTrack('offline'));
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-cyan-600 px-2.5 py-1 font-semibold text-white hover:bg-cyan-500"
              >
                <KeyRound className="h-3 w-3" />
                <span>{t.p2p.useInviteCode}</span>
              </button>
            )}
          </div>
        </div>
      )}

      <p className="text-[10px] leading-relaxed text-neutral-400">{t.p2p.hostStarHint}</p>
    </div>
  );
};
