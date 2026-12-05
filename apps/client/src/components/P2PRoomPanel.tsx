/**
 * 純手機免伺服器 WebRTC P2P 一鍵開房／加入面板（v1.5.7 Phase 2.5.1 ～ 2.5.4）
 *
 * - 支援 Track A：6 位房間碼／分享連結／QR Code（可自填免費輕量信令 Worker 網址，零畫布像素流量）
 * - 支援 Track B：零外部伺服器離線保底模式（壓縮 SDP 邀請碼 LD1O:... / 應答碼 LD1A:... 複製貼上或 QR 直連）
 * - 顯示星狀拓撲人數（2～6 人）、連線狀態與 NAT 穿透診斷建議
 */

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
  Wifi,
} from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { useSocket } from '../context/SocketContext';
import { useAuth } from '../context/AuthContext';
import {
  buildP2PShareUrl,
  normalizeRoomCode,
  parseP2PShareParams,
} from '../engine/p2p/p2pSignalingClient';
import {
  getP2PNetworkSettings,
  setP2PNetworkSettings,
} from '../engine/p2p/p2pSettings';

interface P2PRoomPanelProps {
  /** 是否已在畫布內（開房需先有畫布；若在 Gateway 可先點回調自動建本機畫布再開房） */
  hasActiveCanvas: boolean;
  onEnsureCanvasForHost?: () => Promise<boolean>;
  onRoomEntered?: () => void;
  onOpenTurnSettings?: () => void;
  compact?: boolean;
}

export const P2PRoomPanel: React.FC<P2PRoomPanelProps> = ({
  hasActiveCanvas,
  onEnsureCanvasForHost,
  onRoomEntered,
  onOpenTurnSettings,
  compact = false,
}) => {
  const { t } = useI18n();
  const { user } = useAuth();
  const { p2pStarSession, p2pRoom } = useSocket();

  const [track, setTrack] = useState<'signaling' | 'offline'>(() =>
    getP2PNetworkSettings().signalingUrl ? 'signaling' : 'offline'
  );
  const [signalingUrl, setSignalingUrl] = useState<string>(() => getP2PNetworkSettings().signalingUrl);
  const [joinCode, setJoinCode] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    return parseP2PShareParams(window.location.search)?.roomCode ?? '';
  });

  // 離線 SDP 邀請碼／應答碼狀態
  const [hostOfferCode, setHostOfferCode] = useState('');
  const [hostAnswerInput, setHostAnswerInput] = useState('');
  const [guestOfferInput, setGuestOfferInput] = useState('');
  const [guestAnswerCode, setGuestAnswerCode] = useState('');

  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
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

  const [connectionDiagnostics, setConnectionDiagnostics] = useState<
    Awaited<ReturnType<typeof p2pStarSession.readConnectionDiagnostics>>
  >([]);

  useEffect(() => {
    setConnectionDiagnostics([]);
    if (!p2pRoom.active) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const diagnostics = await p2pStarSession.readConnectionDiagnostics();
      if (disposed) return;
      setConnectionDiagnostics(diagnostics);
      timer = setTimeout(() => void refresh(), 2000);
    };
    void refresh();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [p2pRoom.active, p2pRoom.roomCode, p2pStarSession]);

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

  const handleSaveSignalingUrl = (val: string) => {
    setSignalingUrl(val);
    setP2PNetworkSettings({ signalingUrl: val.trim() });
  };

  const handleCreateRoom = async () => {
    setLocalError(null);
    setBusy(true);
    try {
      if (!hasActiveCanvas) {
        if (onEnsureCanvasForHost) {
          const ok = await onEnsureCanvasForHost();
          if (!ok) {
            setLocalError(t.p2p.needCanvasFirst);
            return;
          }
        } else {
          setLocalError(t.p2p.needCanvasFirst);
          return;
        }
      }
      if (track === 'signaling' && !signalingUrl.trim()) {
        setLocalError(t.p2p.signalingMissingWarn);
        return;
      }
      setP2PNetworkSettings({ signalingUrl: signalingUrl.trim() });
      await p2pStarSession.createHostRoom({
        userId,
        displayName,
        mode: track,
        signalingUrl: signalingUrl.trim(),
      });
      if (track === 'offline') {
        const { offerCode } = await p2pStarSession.createOfflineOfferForGuest();
        setHostOfferCode(offerCode);
      }
    } catch (err: any) {
      setLocalError(err?.message || '建立 P2P 房間失敗');
    } finally {
      setBusy(false);
    }
  };

  const handleJoinByCode = async () => {
    setLocalError(null);
    const norm = normalizeRoomCode(joinCode);
    if (norm.length !== 6) {
      setLocalError(t.p2p.roomCodePlaceholder);
      return;
    }
    if (!signalingUrl.trim()) {
      setLocalError(t.p2p.signalingMissingWarn);
      return;
    }
    setBusy(true);
    try {
      setP2PNetworkSettings({ signalingUrl: signalingUrl.trim() });
      await p2pStarSession.joinRoomByCode({
        roomCode: norm,
        userId,
        displayName,
        signalingUrl: signalingUrl.trim(),
      });
      onRoomEntered?.();
    } catch (err: any) {
      setLocalError(err?.message || '加入 P2P 房間失敗');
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
    setLocalError(null);
    setBusy(true);
    try {
      await p2pStarSession.acceptOfflineAnswer(hostAnswerInput);
      setHostAnswerInput('');
      setHostOfferCode('');
    } catch (err: any) {
      setLocalError(err?.message || '應答碼無效或已過期');
    } finally {
      setBusy(false);
    }
  };

  const handleGuestJoinOffline = async () => {
    setLocalError(null);
    setBusy(true);
    try {
      const { answerCode } = await p2pStarSession.joinOfflineByOffer({
        offerCode: guestOfferInput,
        userId,
        displayName,
      });
      setGuestAnswerCode(answerCode);
      onRoomEntered?.();
    } catch (err: any) {
      setLocalError(err?.message || '邀請碼格式無效');
    } finally {
      setBusy(false);
    }
  };

  const shareUrl = p2pRoom.roomCode
    ? buildP2PShareUrl(p2pRoom.roomCode, p2pRoom.signalingUrl || signalingUrl.trim())
    : '';

  return (
    <div
      data-testid="p2p-room-panel"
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
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-neutral-700 bg-neutral-900 px-2 py-1 text-[11px] text-neutral-300 hover:border-cyan-400/50 hover:text-white"
          >
            <Settings className="h-3 w-3" />
            <span>TURN</span>
          </button>
        )}
      </div>

      <a href="?peer-drawing"
        className="inline-block text-xs text-cyan-300 underline">
        {t.p2p.peerDrawingPilot}
      </a>

      {/* 已連線狀態卡 */}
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

          {connectionDiagnostics.length > 0 && (
            <ul className="space-y-1 text-[11px] text-neutral-300">
              {connectionDiagnostics.map(({ peerId, displayName, route, rttMs }) => (
                <li key={peerId} className="flex flex-wrap items-center gap-x-2">
                  <span>{displayName}</span>
                  {route !== 'unknown' && (
                    <span>{route === 'relay' ? t.p2p.connectionRelay : t.p2p.connectionDirect}</span>
                  )}
                  {rttMs !== null && <span>{t.p2p.connectionRtt.replace('{ms}', String(rttMs))}</span>}
                </li>
              ))}
            </ul>
          )}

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
                      <span>{copiedKey === 'offer' ? t.p2p.copied : t.p2p.copyRoomCode}</span>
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
                <span>{copiedKey === 'answer' ? t.p2p.copied : t.p2p.copyRoomCode}</span>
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
          <div className="grid grid-cols-2 gap-1 rounded-xl border border-neutral-800 bg-neutral-950/70 p-1">
            <button
              type="button"
              onClick={() => {
                setTrack('signaling');
                setLocalError(null);
              }}
              className={`flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-bold transition ${
                track === 'signaling'
                  ? 'bg-cyan-600 text-white'
                  : 'text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200'
              }`}
            >
              <Wifi className="h-3.5 w-3.5" />
              <span>{t.p2p.modeSignalingTab}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setTrack('offline');
                setLocalError(null);
              }}
              className={`flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-bold transition ${
                track === 'offline'
                  ? 'bg-cyan-600 text-white'
                  : 'text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span>{t.p2p.modeOfflineTab}</span>
            </button>
          </div>

          {track === 'signaling' ? (
            <div className="space-y-2.5">
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-neutral-300">
                  {t.p2p.signalingUrlLabel}
                </label>
                <input
                  type="text"
                  value={signalingUrl}
                  onChange={(e) => handleSaveSignalingUrl(e.target.value)}
                  placeholder={t.p2p.signalingUrlPlaceholder}
                  className="w-full rounded-xl border border-neutral-700 bg-neutral-900 px-3 py-1.5 font-mono text-xs text-neutral-100 outline-none focus:border-cyan-400"
                />
                <p className="text-[10px] leading-relaxed text-neutral-400">{t.p2p.signalingUrlHint}</p>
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
          ) : (
            <div className="space-y-2.5">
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
        <div className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-[11px] text-rose-200">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
          <span>{localError || p2pRoom.errorMessage}</span>
        </div>
      )}

      <p className="text-[10px] leading-relaxed text-neutral-400">{t.p2p.hostStarHint}</p>
    </div>
  );
};
