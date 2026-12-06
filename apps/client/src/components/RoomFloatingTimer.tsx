import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Timer,
  Play,
  Pause,
  RotateCcw,
  X,
  Volume2,
  VolumeX,
  Bell,
  ChevronDown,
  ChevronUp,
  GripHorizontal,
  Trash2,
  ImageDown,
} from 'lucide-react';
import {
  canEditRoomCollab,
  canManageRoomCollab,
  computeTimerRemainingSec,
  ROOM_TIMER_MAX_TITLE_LEN,
  type RoomCollabActorRole,
} from '@atelier/shared';
import { useSocket } from '../context/SocketContext';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../context/I18nContext';
import { playTimerChime, playTimerTick } from '../utils/timerSound';
import { composeKeepsake, keepsakeDate, keepsakePainterLine } from '../utils/roundKeepsake';

const PRESET_MINUTES = [15, 30, 45, 60] as const;
const POS_STORAGE_KEY = 'lumina_room_timer_pos_v1';
const SOUND_STORAGE_KEY = 'lumina_room_timer_sound_v1';

interface RoomFloatingTimerProps {
  isOpen: boolean;
  onClose: () => void;
  actorRole: RoomCollabActorRole | null;
  isOfflineCanvas: boolean;
  /** Merged picture of the open canvas (for 本輪紀念圖) */
  renderCanvasPreview?: () => Promise<string | null>;
  /** Names of the painters in the room */
  painterNames?: string[];
}

function formatMMSS(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function loadSavedPos(): { x: number; y: number } {
  if (typeof window === 'undefined') return { x: 16, y: 68 };
  try {
    const raw = localStorage.getItem(POS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { x?: number; y?: number };
      if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
        return {
          x: Math.max(8, Math.min(window.innerWidth - 180, parsed.x)),
          y: Math.max(52, Math.min(window.innerHeight - 80, parsed.y)),
        };
      }
    }
  } catch {
    // ignore
  }
  return { x: Math.max(16, window.innerWidth - 320), y: 68 };
}

function loadSoundPrefs(): { muted: boolean; lastTenTick: boolean } {
  if (typeof window === 'undefined') return { muted: false, lastTenTick: true };
  try {
    const raw = localStorage.getItem(SOUND_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { muted?: boolean; lastTenTick?: boolean };
      return {
        muted: Boolean(parsed.muted),
        lastTenTick: parsed.lastTenTick !== false,
      };
    }
  } catch {
    // ignore
  }
  return { muted: false, lastTenTick: true };
}

export const RoomFloatingTimer: React.FC<RoomFloatingTimerProps> = ({
  isOpen,
  onClose,
  actorRole,
  isOfflineCanvas,
  renderCanvasPreview,
  painterNames = [],
}) => {
  const { t } = useI18n();
  const [keepsakeState, setKeepsakeState] = useState<'idle' | 'busy' | 'saved' | 'failed'>('idle');
  const rc = t.roomCollab;
  const { user } = useAuth();
  const { roomTimer, updateRoomTimer, p2pRoom } = useSocket();

  const [collapsed, setCollapsed] = useState(false);
  const [pos, setPos] = useState<{ x: number; y: number }>(() => loadSavedPos());
  const [titleInput, setTitleInput] = useState('');
  const [customMinutes, setCustomMinutes] = useState('30');
  const [soundPrefs, setSoundPrefs] = useState(() => loadSoundPrefs());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [justFinishedId, setJustFinishedId] = useState<string | null>(null);

  const chimedTimerIdRef = useRef<string | null>(null);
  const lastTickSecRef = useRef<number | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const isLocalSolo = isOfflineCanvas && !p2pRoom.active;
  const canEdit = isLocalSolo || p2pRoom.active || canEditRoomCollab(actorRole);
  const canManage = isLocalSolo || (p2pRoom.active ? p2pRoom.role === 'host' : canManageRoomCollab(actorRole));
  const myUserId = user?.id || (p2pRoom.active ? p2pRoom.localPeerId : 'local-artist');
  const exportKeepsake = async () => {
    if (!renderCanvasPreview || !roomTimer) return;
    setKeepsakeState('busy');
    try {
      const url = await renderCanvasPreview();
      if (!url) throw new Error('no canvas preview');
      const now = new Date();
      const theme = roomTimer.title?.trim() || t.roomPlus.keepsakeUntitled;
      const picture = await composeKeepsake(url, {
        theme: t.roomPlus.keepsakeTheme.replace('{title}', theme),
        date: keepsakeDate(now),
        painters: t.roomPlus.keepsakePainters.replace('{names}', keepsakePainterLine([roomTimer.startedBy.displayName, ...painterNames])),
      });
      const blob = await new Promise<Blob>((resolve, reject) => picture.toBlob((b) => (b ? resolve(b) : reject(new Error('png encode failed'))), 'image/png'));
      const href = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = href;
      a.download = `lumina-keepsake-${keepsakeDate(now).replace(/[: ]/g, '-')}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
      setKeepsakeState('saved');
    } catch (error) {
      console.warn('[keepsake] export failed', error);
      setKeepsakeState('failed');
    }
    setTimeout(() => setKeepsakeState('idle'), 2500);
  };

  const isStarter = Boolean(roomTimer && roomTimer.startedBy.userId === myUserId);
  const canControlActive = canEdit && (canManage || isStarter || !roomTimer || roomTimer.status === 'idle' || roomTimer.status === 'finished');

  // Keep synced display time ticking every 250ms while running
  useEffect(() => {
    if (!roomTimer || roomTimer.status !== 'running') {
      setNowMs(Date.now());
      return;
    }
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [roomTimer]);

  const remainingSec = useMemo(() => {
    if (!roomTimer) {
      const m = Math.max(1, Math.min(180, Number(customMinutes) || 30));
      return m * 60;
    }
    return computeTimerRemainingSec(roomTimer, nowMs);
  }, [roomTimer, nowMs, customMinutes]);

  const effectiveStatus = useMemo(() => {
    if (!roomTimer) return 'idle';
    if (roomTimer.status === 'running' && remainingSec <= 0) return 'finished';
    return roomTimer.status;
  }, [roomTimer, remainingSec]);

  // Chime on finish + optional gentle tick on last 10 seconds
  useEffect(() => {
    if (!roomTimer) {
      lastTickSecRef.current = null;
      return;
    }
    if (roomTimer.status === 'running' && remainingSec > 0 && remainingSec <= 10) {
      if (lastTickSecRef.current !== remainingSec) {
        lastTickSecRef.current = remainingSec;
        if (!soundPrefs.muted && soundPrefs.lastTenTick && roomTimer.soundEnabled !== false) {
          playTimerTick();
        }
      }
    }
    if (effectiveStatus === 'finished' && chimedTimerIdRef.current !== roomTimer.id) {
      chimedTimerIdRef.current = roomTimer.id;
      setJustFinishedId(roomTimer.id);
      if (!soundPrefs.muted && roomTimer.soundEnabled !== false) {
        playTimerChime();
      }
    }
  }, [roomTimer, remainingSec, effectiveStatus, soundPrefs]);

  // Persist sound preferences
  useEffect(() => {
    try {
      localStorage.setItem(SOUND_STORAGE_KEY, JSON.stringify(soundPrefs));
    } catch {
      // ignore
    }
  }, [soundPrefs]);

  // Keep position inside viewport on resize
  useEffect(() => {
    const onResize = () => {
      setPos((p) => ({
        x: Math.max(8, Math.min(window.innerWidth - 180, p.x)),
        y: Math.max(52, Math.min(window.innerHeight - 80, p.y)),
      }));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Show timer capsule automatically if another member started a timer in the room
  const shouldRender = isOpen || Boolean(roomTimer && (effectiveStatus === 'running' || effectiveStatus === 'paused' || effectiveStatus === 'finished'));
  if (!shouldRender) return null;

  const progressPct = roomTimer && roomTimer.durationSec > 0
    ? Math.max(0, Math.min(100, ((roomTimer.durationSec - remainingSec) / roomTimer.durationSec) * 100))
    : 0;

  const modeBadge = p2pRoom.active
    ? rc.modeP2P
    : isOfflineCanvas
      ? rc.modeSolo
      : rc.modeSynced;

  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, input')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startX: e.clientX, startY: e.clientY, origX: pos.x, origY: pos.y };
  };

  const onDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    const nx = Math.max(8, Math.min(window.innerWidth - (collapsed ? 148 : 288), dragRef.current.origX + dx));
    const ny = Math.max(52, Math.min(window.innerHeight - 64, dragRef.current.origY + dy));
    setPos({ x: nx, y: ny });
  };

  const endDrag = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    try {
      localStorage.setItem(POS_STORAGE_KEY, JSON.stringify(pos));
    } catch {
      // ignore
    }
  };

  const handleStart = (minutesOverride?: number) => {
    if (!canControlActive) return;
    const mins = Math.max(1, Math.min(180, Math.round(minutesOverride ?? (Number(customMinutes) || 30))));
    setCustomMinutes(String(mins));
    setJustFinishedId(null);
    updateRoomTimer({
      action: 'start',
      title: titleInput.trim().slice(0, ROOM_TIMER_MAX_TITLE_LEN),
      durationSec: mins * 60,
      soundEnabled: !soundPrefs.muted,
    });
  };

  const handlePauseOrResume = () => {
    if (!canControlActive) return;
    if (!roomTimer) {
      handleStart();
      return;
    }
    if (effectiveStatus === 'running') {
      updateRoomTimer({ action: 'pause' });
    } else if (effectiveStatus === 'paused') {
      updateRoomTimer({ action: 'resume' });
    } else {
      handleStart();
    }
  };

  const handleReset = () => {
    if (!canControlActive || !roomTimer) return;
    setJustFinishedId(null);
    updateRoomTimer({ action: 'reset' });
  };

  const handleClear = () => {
    if (!canControlActive) return;
    setJustFinishedId(null);
    updateRoomTimer({ action: 'clear' });
    onClose();
  };

  const statusDotClass =
    effectiveStatus === 'running'
      ? 'bg-emerald-400 animate-pulse'
      : effectiveStatus === 'paused'
        ? 'bg-amber-400'
        : effectiveStatus === 'finished'
          ? 'bg-rose-400 animate-ping'
          : 'bg-neutral-500';

  return (
    <div
      data-testid="room-floating-timer"
      style={{ left: `${pos.x}px`, top: `${pos.y}px` }}
      className="fixed z-40 select-none"
    >
      {collapsed ? (
        <div
          onPointerDown={startDrag}
          onPointerMove={onDragMove}
          onPointerUp={endDrag}
          className="flex items-center gap-2 rounded-full border border-white/15 bg-neutral-900/80 px-3 py-1.5 text-neutral-100 shadow-xl backdrop-blur-md cursor-grab active:cursor-grabbing"
        >
          <span className={`h-2 w-2 rounded-full ${statusDotClass}`} />
          <Timer className="h-3.5 w-3.5 text-indigo-300" />
          <span className="font-mono text-sm font-semibold tabular-nums tracking-tight">
            {formatMMSS(remainingSec)}
          </span>
          <button
            type="button"
            onClick={() => setCollapsed(false)}
            title={rc.expandTimer}
            aria-label={rc.expandTimer}
            className="rounded-full p-0.5 text-neutral-300 hover:bg-white/10 hover:text-white"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : (
        <div className="w-72 rounded-2xl border border-white/15 bg-neutral-950/85 text-neutral-100 shadow-2xl backdrop-blur-xl overflow-hidden">
          {/* Draggable header */}
          <div
            onPointerDown={startDrag}
            onPointerMove={onDragMove}
            onPointerUp={endDrag}
            className="flex items-center justify-between gap-2 border-b border-white/10 bg-white/[0.04] px-3 py-2 cursor-grab active:cursor-grabbing"
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <GripHorizontal className="h-3.5 w-3.5 shrink-0 text-neutral-500" />
              <span className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass}`} />
              <span className="truncate text-xs font-semibold text-neutral-100">{rc.timerTitle}</span>
              <span className="shrink-0 rounded-full bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-medium text-indigo-200 border border-indigo-400/25">
                {modeBadge}
              </span>
            </div>
            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={() => setCollapsed(true)}
                title={rc.collapseTimer}
                aria-label={rc.collapseTimer}
                className="rounded-md p-1 text-neutral-400 hover:bg-white/10 hover:text-white"
              >
                <ChevronUp className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={onClose}
                title={rc.close}
                aria-label={rc.close}
                className="rounded-md p-1 text-neutral-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="p-3 space-y-2.5">
            {/* Active topic + countdown display */}
            <div className="rounded-xl bg-black/35 border border-white/10 px-3 py-2.5 text-center">
              {roomTimer?.title && (
                <div className="mb-1 truncate text-[11px] font-medium text-indigo-300" title={roomTimer.title}>
                  🎨 {roomTimer.title}
                </div>
              )}
              <div
                data-testid="room-timer-display"
                className={`font-mono text-3xl font-bold tabular-nums tracking-tight ${
                  effectiveStatus === 'finished'
                    ? 'text-rose-400'
                    : effectiveStatus === 'running' && remainingSec <= 10
                      ? 'text-amber-300'
                      : 'text-white'
                }`}
              >
                {formatMMSS(remainingSec)}
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className={`h-full transition-all duration-300 ${
                    effectiveStatus === 'finished'
                      ? 'bg-rose-500'
                      : effectiveStatus === 'paused'
                        ? 'bg-amber-400'
                        : 'bg-gradient-to-r from-indigo-500 via-cyan-400 to-emerald-400'
                  }`}
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              {effectiveStatus === 'finished' && (
                <div className="mt-1.5 text-[11px] font-semibold text-rose-300">
                  🔔 {rc.timerFinished}
                </div>
              )}
              {roomTimer && (
                <div className="mt-1 text-[10px] text-neutral-400 truncate">
                  {rc.startedBy.replace('{name}', roomTimer.startedBy.displayName)}
                </div>
              )}
            </div>

            {/* Topic + Quick presets (when idle/finished or controller) */}
            {canControlActive && (
              <>
                <input
                  type="text"
                  value={titleInput}
                  maxLength={ROOM_TIMER_MAX_TITLE_LEN}
                  onChange={(e) => setTitleInput(e.target.value)}
                  placeholder={rc.timerTopicPlaceholder}
                  className="w-full rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs text-neutral-100 placeholder-neutral-500 focus:border-indigo-400/60 focus:outline-none"
                />

                <div className="flex items-center gap-1">
                  {PRESET_MINUTES.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => handleStart(m)}
                      className="flex-1 rounded-lg border border-white/10 bg-white/5 py-1 text-[11px] font-medium text-neutral-200 transition hover:border-indigo-400/50 hover:bg-indigo-500/20"
                    >
                      {m}m
                    </button>
                  ))}
                  <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-1.5 py-0.5">
                    <input
                      type="number"
                      min={1}
                      max={180}
                      value={customMinutes}
                      onChange={(e) => setCustomMinutes(e.target.value)}
                      aria-label={rc.customMinutes}
                      className="w-10 bg-transparent text-center font-mono text-[11px] text-neutral-100 focus:outline-none"
                    />
                    <span className="text-[10px] text-neutral-400">m</span>
                  </div>
                </div>
              </>
            )}

            {/* Main controls */}
            {canControlActive ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="room-timer-primary-btn"
                  onClick={handlePauseOrResume}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500"
                >
                  {effectiveStatus === 'running' ? (
                    <>
                      <Pause className="h-3.5 w-3.5" />
                      <span>{rc.pause}</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-3.5 w-3.5" />
                      <span>{effectiveStatus === 'paused' ? rc.resume : rc.start}</span>
                    </>
                  )}
                </button>
                {roomTimer && (
                  <>
                    <button
                      type="button"
                      onClick={handleReset}
                      title={rc.reset}
                      aria-label={rc.reset}
                      className="rounded-lg border border-white/10 bg-white/5 p-1.5 text-neutral-300 hover:bg-white/10 hover:text-white"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      data-testid="room-timer-clear-btn"
                      onClick={handleClear}
                      title={rc.clearTimer}
                      aria-label={rc.clearTimer}
                      className="rounded-lg border border-white/10 bg-white/5 p-1.5 text-neutral-300 hover:border-rose-400/40 hover:bg-rose-500/20 hover:text-rose-200"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}
              </div>
            ) : (
              <div className="rounded-lg bg-white/5 px-2.5 py-1.5 text-[11px] text-neutral-400 text-center">
                {canEdit ? rc.timerControlledByOther : rc.readOnlyHint}
              </div>
            )}

            {roomTimer && renderCanvasPreview && (
              <button
                type="button"
                data-testid="room-timer-keepsake-btn"
                disabled={keepsakeState === 'busy'}
                onClick={() => { void exportKeepsake(); }}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-indigo-400/30 bg-indigo-500/10 px-3 py-1.5 text-[11px] font-semibold text-indigo-100 transition hover:bg-indigo-500/20 disabled:opacity-50"
              >
                <ImageDown className="h-3.5 w-3.5" />
                <span>{keepsakeState === 'saved' ? t.roomPlus.keepsakeSaved : keepsakeState === 'failed' ? t.roomPlus.keepsakeFailed : t.roomPlus.keepsake}</span>
              </button>
            )}

            {/* Sound controls */}
            <div className="flex items-center justify-between gap-1 border-t border-white/10 pt-2 text-[11px] text-neutral-400">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setSoundPrefs((s) => ({ ...s, muted: !s.muted }))}
                  className={`flex items-center gap-1 rounded-md px-2 py-1 transition ${
                    soundPrefs.muted
                      ? 'bg-white/5 text-neutral-500'
                      : 'bg-indigo-500/15 text-indigo-200'
                  }`}
                >
                  {soundPrefs.muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                  <span>{soundPrefs.muted ? rc.soundMuted : rc.soundOn}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSoundPrefs((s) => ({ ...s, lastTenTick: !s.lastTenTick }))}
                  disabled={soundPrefs.muted}
                  title={rc.lastTenTick}
                  className={`rounded-md px-1.5 py-1 transition disabled:opacity-40 ${
                    soundPrefs.lastTenTick && !soundPrefs.muted
                      ? 'bg-emerald-500/15 text-emerald-200'
                      : 'bg-white/5 text-neutral-400'
                  }`}
                >
                  10s
                </button>
              </div>
              <button
                type="button"
                onClick={() => { playTimerChime(); }}
                title={rc.testSound}
                className="flex items-center gap-1 rounded-md bg-white/5 px-2 py-1 text-neutral-300 transition hover:bg-white/10 hover:text-white"
              >
                <Bell className="h-3 w-3" />
                <span>{rc.testSound}</span>
              </button>
            </div>
            {justFinishedId && roomTimer?.id === justFinishedId && (
              <div className="text-center text-[10px] text-amber-300/90">{rc.timeUpChimePlayed}</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
