import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, LogOut, Radio, Settings2, Users, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../context/I18nContext';
import { useSocket } from '../context/SocketContext';
import { signalingFailureText } from './p2pFailureText';
import { getEffectiveSignalingUrl, OFFICIAL_SIGNALING_URL } from '../engine/p2p/p2pSettings';
import { buildP2PShareUrl, normalizeRoomCode } from '../engine/p2p/p2pSignalingClient';
import { useAnchoredPopover } from '../utils/popoverPosition';

async function copyToClipboard(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  if (typeof document !== 'undefined') {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

export interface WorkspaceP2PToggleProps {
  compact?: boolean;
  onOpenP2PPanel?: () => void;
}

export const WorkspaceP2PToggle: React.FC<WorkspaceP2PToggleProps> = ({
  compact,
  onOpenP2PPanel,
}) => {
  const { t } = useI18n();
  const { user } = useAuth();
  const { p2pRoom, p2pStarSession } = useSocket();
  const [open, setOpen] = useState(false);
  const [joinCode, setJoinCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState<'code' | 'link' | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const pos = useAnchoredPopover(open, btnRef, popRef, {
    align: 'right',
    gap: 6,
    margin: 8,
    fallbackWidth: 288,
  });

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target) || popRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const effectiveSignalingUrl = getEffectiveSignalingUrl();
  const signalingFailure = signalingFailureText(p2pRoom.natDiagnosis?.code, t);
  const activeShareUrl = p2pRoom.active && p2pRoom.roomCode
    ? buildP2PShareUrl(
        p2pRoom.roomCode,
        p2pRoom.signalingUrl && p2pRoom.signalingUrl !== OFFICIAL_SIGNALING_URL ? p2pRoom.signalingUrl : undefined
      )
    : '';

  const handleQuickHost = async () => {
    setError('');
    if (!effectiveSignalingUrl) {
      setOpen(false);
      onOpenP2PPanel?.();
      return;
    }
    setBusy(true);
    try {
      await p2pStarSession.createHostRoom({
        userId: user?.id || 'local-artist',
        displayName: user?.displayName || 'Painter',
        mode: 'signaling',
        signalingUrl: effectiveSignalingUrl,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : t.p2p.quickOpenRoom);
    } finally {
      setBusy(false);
    }
  };

  const handleQuickJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const code = normalizeRoomCode(joinCode);
    if (code.length !== 6) {
      setError(t.p2p.quickJoinPlaceholder);
      return;
    }
    if (!effectiveSignalingUrl) {
      setOpen(false);
      onOpenP2PPanel?.();
      return;
    }
    setBusy(true);
    try {
      await p2pStarSession.joinRoomByCode({
        roomCode: code,
        userId: user?.id || 'local-artist',
        displayName: user?.displayName || 'Painter',
        signalingUrl: effectiveSignalingUrl,
      });
      setJoinCode('');
    } catch (err) {
      setError(err instanceof Error ? err.message : t.p2p.quickJoinBtn);
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async (kind: 'code' | 'link', text: string) => {
    if (!text) return;
    await copyToClipboard(text).catch(() => {});
    setCopied(kind);
    window.setTimeout(() => setCopied((prev) => (prev === kind ? null : prev)), 1800);
  };

  const handleLeave = async () => {
    setBusy(true);
    try {
      await p2pStarSession.leaveRoom({ notifyPeers: true, preserveBanner: false });
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const memberCount = Math.max(1, p2pRoom.members.length);

  return (
    <div className="relative flex shrink-0 items-center">
      <button
        ref={btnRef}
        type="button"
        data-workspace-p2p-btn=""
        aria-expanded={open}
        aria-label={t.p2p.quickOpenRoom}
        title={p2pRoom.active ? `P2P · ${p2pRoom.roomCode} (${memberCount})` : t.p2p.quickOpenRoom}
        onClick={() => setOpen((v) => !v)}
        className={`flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2 text-xs font-semibold transition active:scale-95 ${
          p2pRoom.active
            ? 'border-cyan-400/70 bg-cyan-500/20 text-cyan-100 shadow-sm shadow-cyan-500/20'
            : 'border-cyan-500/40 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20'
        }`}
      >
        <Radio
          aria-hidden="true"
          className={`h-3.5 w-3.5 shrink-0 ${p2pRoom.active ? 'text-emerald-300 animate-pulse atelier-motion-animate' : 'text-cyan-300'}`}
        />
        {p2pRoom.active ? (
          <span className="font-mono text-[11px] tabular-nums whitespace-nowrap">
            {p2pRoom.roomCode || 'P2P'} · {memberCount}
          </span>
        ) : (
          !compact && <span className="whitespace-nowrap">{t.p2p.quickOpenRoom}</span>
        )}
      </button>

      {open && typeof document !== 'undefined' && createPortal(
        <div
          ref={popRef}
          role="dialog"
          aria-label={t.p2p.quickOpenRoom}
          data-workspace-p2p-popover=""
          style={{ top: pos.top, left: pos.left, maxHeight: pos.maxHeight }}
          className="atelier-popover atelier-menu-in fixed z-[85] w-72 max-w-[calc(100vw-16px)] overflow-y-auto space-y-2.5 p-3 shadow-2xl"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-bold text-cyan-100">
              <Radio className="h-3.5 w-3.5 text-cyan-400" />
              <span>{t.p2p.quickOpenRoom}</span>
            </span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={t.common.close}
              className="atelier-icon-btn h-6 w-6"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {error && (
            <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-950/60 px-2.5 py-1.5 text-[11px] text-rose-200">
              {signalingFailure?.title ?? error}
            </div>
          )}

          {p2pRoom.active ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between rounded-xl border border-cyan-500/35 bg-neutral-950/80 px-3 py-2">
                <div>
                  <div className="text-[10px] text-neutral-400">
                    {p2pRoom.role === 'host' ? t.p2p.badgeHost : t.p2p.badgeGuest}
                  </div>
                  <div className="font-mono text-base font-black tracking-widest text-cyan-200 select-all">
                    {p2pRoom.roomCode || 'OFFLINE'}
                  </div>
                </div>
                <span className="inline-flex items-center gap-1 rounded-full bg-cyan-500/15 px-2 py-0.5 text-[11px] font-semibold text-cyan-200">
                  <Users className="h-3 w-3" />
                  {memberCount}/{p2pRoom.maxMembers}
                </span>
              </div>

              {p2pRoom.roomCode && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleCopy('code', p2pRoom.roomCode)}
                    className="flex h-8 flex-1 items-center justify-center gap-1 rounded-lg border border-neutral-700 bg-neutral-800 px-2 text-[11px] font-semibold text-neutral-100 hover:bg-neutral-700"
                  >
                    {copied === 'code' ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                    <span>{p2pRoom.roomCode}</span>
                  </button>
                  {activeShareUrl && (
                    <button
                      type="button"
                      onClick={() => void handleCopy('link', activeShareUrl)}
                      className="flex h-8 flex-1 items-center justify-center gap-1 rounded-lg bg-cyan-600 px-2 text-[11px] font-semibold text-white hover:bg-cyan-500"
                    >
                      {copied === 'link' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      <span>{copied === 'link' ? t.server.copied : t.gateway.copyUrl}</span>
                    </button>
                  )}
                </div>
              )}

              <div className="flex items-center gap-1.5 pt-0.5">
                {onOpenP2PPanel && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onOpenP2PPanel();
                    }}
                    className="flex h-8 flex-1 items-center justify-center gap-1 rounded-lg border border-neutral-700 bg-neutral-800/80 px-2 text-[11px] font-medium text-neutral-200 hover:bg-neutral-700"
                  >
                    <Settings2 className="h-3.5 w-3.5" />
                    <span>{t.p2p.quickAdvanced}</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleLeave()}
                  className="flex h-8 items-center justify-center gap-1 rounded-lg bg-rose-600/20 border border-rose-500/40 px-2.5 text-[11px] font-semibold text-rose-200 hover:bg-rose-600 hover:text-white transition"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>{t.p2p.leaveRoomBtn}</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {!effectiveSignalingUrl && (
                <p className="rounded-lg border border-amber-500/30 bg-amber-950/30 px-2.5 py-2 text-[11px] text-amber-200/90 leading-relaxed">
                  {t.p2p.quickNoSignalingHint}
                </p>
              )}

              <button
                type="button"
                disabled={busy}
                onClick={() => void handleQuickHost()}
                className="flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-cyan-600 px-3 text-xs font-bold text-white shadow transition hover:bg-cyan-500 disabled:opacity-50"
              >
                <Radio className="h-3.5 w-3.5" />
                <span>{t.p2p.quickCreateRoom}</span>
              </button>

              <form onSubmit={(e) => void handleQuickJoin(e)} className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={joinCode}
                  onChange={(e) => setJoinCode(normalizeRoomCode(e.target.value))}
                  placeholder={t.p2p.quickJoinPlaceholder}
                  maxLength={6}
                  className="h-8 flex-1 rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 font-mono text-xs tracking-widest text-white uppercase outline-none focus:border-cyan-500"
                />
                <button
                  type="submit"
                  disabled={busy || joinCode.length < 6}
                  className="h-8 rounded-lg bg-indigo-600 px-3 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-40"
                >
                  {t.p2p.quickJoinBtn}
                </button>
              </form>

              {onOpenP2PPanel && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpenP2PPanel();
                  }}
                  className="flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-neutral-700/80 bg-neutral-900 px-2.5 text-[11px] font-medium text-neutral-300 transition hover:bg-neutral-800 hover:text-white"
                >
                  <Settings2 className="h-3.5 w-3.5" />
                  <span>{t.p2p.quickAdvanced}</span>
                </button>
              )}
            </div>
          )}
        </div>,
        document.body
      )}
    </div>
  );
};
