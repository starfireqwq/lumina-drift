/**
 * P2P 星狀房間頂部狀態條、15 秒 ICE Restart 重連倒數、NAT 診斷與房主離線防白畫保檔橫幅
 * （v1.5.7 Phase 2.5.3 & 2.5.4）
 */

import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import {
  KeyRound,
  AlertTriangle,
  Check,
  Copy,
  Download,
  LogOut,
  Radio,
  RefreshCw,
  Settings,
  ShieldAlert,
  Users,
  X,
} from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { signalingFailureText } from './p2pFailureText';
import { useRoomBarSlot } from './workspace/roomBarSlot';
import type { P2PRoomSnapshot } from '../engine/p2p/P2PStarSession';

interface P2PRoomStatusBannerProps {
  p2pRoom: P2PRoomSnapshot;
  onSaveLumina: () => void;
  onLeaveRoom: () => void;
  onDismissHostLeft: () => void;
  onOpenP2PModal: () => void;
  onOpenTurnSettings: () => void;
  /** Leaves the room that did not open and shows the invite code way */
  onUseInviteCode: () => void;
}

export const P2PRoomStatusBanner: React.FC<P2PRoomStatusBannerProps> = ({
  p2pRoom,
  onSaveLumina,
  onLeaveRoom,
  onDismissHostLeft,
  onOpenP2PModal,
  onOpenTurnSettings,
  onUseInviteCode,
}) => {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const slot = useRoomBarSlot();

  const copyCode = async () => {
    if (!p2pRoom.roomCode) return;
    try {
      await navigator.clipboard.writeText(p2pRoom.roomCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard failures
    }
  };

  // 1. 房主徹底離線：防白畫保檔橫幅（一鍵另存 .lumina）
  if (p2pRoom.hostLeftPreservedBanner) {
    return (
      <div
        role="alert"
        data-testid="p2p-host-left-banner"
        className="fixed bottom-4 left-1/2 z-[65] w-[min(94vw,640px)] -translate-x-1/2 rounded-2xl border border-amber-400/50 bg-neutral-950/95 p-4 text-neutral-100 shadow-2xl backdrop-blur-md"
      >
        <div className="flex items-start gap-3">
          <div className="mt-0.5 rounded-xl bg-amber-500/20 p-2 text-amber-300">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-bold text-amber-200">{t.p2p.hostLeftTitle}</h4>
              <button
                type="button"
                onClick={onDismissHostLeft}
                aria-label={t.common.close}
                className="rounded-lg p-1 text-neutral-400 hover:bg-neutral-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs leading-relaxed text-neutral-300">{t.p2p.hostLeftDesc}</p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                data-testid="p2p-host-left-save-btn"
                onClick={() => {
                  onSaveLumina();
                  onDismissHostLeft();
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3.5 py-2 text-xs font-bold text-neutral-950 transition hover:bg-amber-400"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{t.p2p.hostLeftSaveBtn}</span>
              </button>
              <button
                type="button"
                onClick={onDismissHostLeft}
                className="rounded-xl border border-neutral-700 bg-neutral-900 px-3 py-2 text-xs font-medium text-neutral-200 transition hover:bg-neutral-800"
              >
                {t.p2p.hostLeftContinueBtn}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!p2pRoom.active) return null;

  const natCode = p2pRoom.natDiagnosis?.code;
  const signalingFailure = signalingFailureText(natCode, t);
  const showNatWarn =
    natCode && natCode !== 'ok' && (p2pRoom.status === 'failed' || p2pRoom.status === 'reconnecting');

  const bar = (
    <div
      data-testid="p2p-room-status-banner"
      className={slot
        ? 'flex flex-col gap-1 px-2 py-1'
        : 'pointer-events-none fixed left-[var(--atelier-canvas-middle,50%)] top-[max(3.5rem,calc(var(--atelier-canvas-top,0px)+0.5rem))] z-[60] flex w-[min(94vw,640px,calc(var(--atelier-canvas-width,100vw)-1rem))] -translate-x-1/2 flex-col gap-2'}
    >
      {/* 主狀態膠囊 */}
      <div className="pointer-events-auto flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-500/40 bg-neutral-950/90 px-3 py-1.5 text-xs text-neutral-100 shadow-lg backdrop-blur-md">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-md bg-cyan-500/20 px-2 py-0.5 text-[11px] font-bold text-cyan-200">
            <Radio className="h-3 w-3 animate-pulse" />
            <span>{p2pRoom.role === 'host' ? t.p2p.badgeHost : t.p2p.badgeGuest}</span>
          </span>
          {p2pRoom.roomCode && (
            <button
              type="button"
              onClick={() => void copyCode()}
              className="inline-flex items-center gap-1 rounded-md border border-neutral-700 bg-neutral-900 px-2 py-0.5 font-mono text-[11px] font-bold tracking-widest text-white hover:border-cyan-400"
              title={t.p2p.copyRoomCode}
            >
              <span>{p2pRoom.roomCode}</span>
              {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3 text-neutral-400" />}
            </button>
          )}
          <span className="inline-flex items-center gap-1 text-[11px] text-neutral-300">
            <Users className="h-3 w-3 text-cyan-300" />
            <span>
              {t.p2p.membersCount
                .replace('{count}', String(Math.max(1, p2pRoom.members.length)))
                .replace('{max}', String(p2pRoom.maxMembers))}
            </span>
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {p2pRoom.status === 'syncing' && p2pRoom.syncProgress && (
            <span className="text-[11px] text-cyan-300">
              {t.p2p.statusSyncing
                .replace('{received}', String(p2pRoom.syncProgress.received))
                .replace('{total}', String(p2pRoom.syncProgress.total))}
            </span>
          )}
          <button
            type="button"
            onClick={onOpenP2PModal}
            className="rounded-lg border border-neutral-700 bg-neutral-900 px-2 py-1 text-[11px] font-medium text-neutral-200 hover:bg-neutral-800"
          >
            {t.p2p.manageRoomBtn}
          </button>
          <button
            type="button"
            onClick={onLeaveRoom}
            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/25"
          >
            <LogOut className="h-3 w-3" />
            <span>{t.p2p.leaveRoomBtn}</span>
          </button>
        </div>
      </div>

      {/* 15 秒 ICE Restart 自動重連倒數條 */}
      {p2pRoom.status === 'reconnecting' && p2pRoom.reconnectSecondsLeft !== null && (
        <div
          role="status"
          data-testid="p2p-reconnecting-bar"
          className="pointer-events-auto flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-950/90 px-3 py-2 text-xs text-amber-100 shadow-lg"
        >
          <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-amber-300" />
          <span>
            {t.p2p.statusReconnecting.replace('{sec}', String(p2pRoom.reconnectSecondsLeft))}
          </span>
        </div>
      )}

      {/* 嚴格對稱 NAT / TURN / 信令診斷建議 */}
      {showNatWarn && (
        <div
          role="alert"
          data-testid="p2p-nat-diagnosis-bar"
          className="pointer-events-auto flex items-start gap-2.5 rounded-xl border border-rose-500/40 bg-neutral-950/95 px-3 py-2.5 text-xs text-rose-100 shadow-lg"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="font-bold text-rose-200">
              {natCode === 'turn_auth_or_unreachable'
                ? t.p2p.natTurnFailTitle
                : signalingFailure?.title ?? t.p2p.natSymmetricTitle}
            </div>
            <p className="text-[11px] leading-relaxed text-neutral-300">
              {natCode === 'turn_auth_or_unreachable'
                ? t.p2p.natTurnFailAdvice
                : signalingFailure?.advice ?? t.p2p.natSymmetricAdvice}
            </p>
            <div className="flex flex-wrap gap-1.5 pt-1">
              {signalingFailure && (
                <button
                  type="button"
                  data-testid="p2p-use-invite-code"
                  onClick={onUseInviteCode}
                  className="inline-flex items-center gap-1 rounded-lg bg-cyan-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-cyan-500"
                >
                  <KeyRound className="h-3 w-3" />
                  <span>{t.p2p.useInviteCode}</span>
                </button>
              )}
              {natCode !== 'signaling_room_missing' && (
                <button
                  type="button"
                  onClick={onOpenTurnSettings}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-400/40 bg-indigo-500/20 px-2.5 py-1 text-[11px] font-semibold text-indigo-200 hover:bg-indigo-500/30"
                >
                  <Settings className="h-3 w-3" />
                  <span>{t.p2p.openTurnSettings}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
  return slot ? createPortal(bar, slot) : bar;
};
