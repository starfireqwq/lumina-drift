import React, { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Plus,
  Trash2,
  Check,
  X,
  Send,
  Lock,
  Clock,
  Sparkles,
} from 'lucide-react';
import {
  canEditRoomCollab,
  canManageRoomCollab,
  formatRoomPollSummary,
  getRoomPollStats,
  resolveRoomPollState,
  ROOM_POLL_MAX_OPTION_LEN,
  ROOM_POLL_MAX_OPTIONS,
  ROOM_POLL_MAX_QUESTION_LEN,
  ROOM_POLL_MIN_OPTIONS,
  type RoomCollabActorRole,
} from '@atelier/shared';
import { useSocket } from '../context/SocketContext';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../context/I18nContext';

interface RoomPollPanelProps {
  isOpen: boolean;
  onClose: () => void;
  actorRole: RoomCollabActorRole | null;
  isOfflineCanvas: boolean;
}

const DURATION_CHOICES = [
  { labelKey: 'noLimit' as const, sec: null },
  { label: '1m', sec: 60 },
  { label: '3m', sec: 180 },
  { label: '5m', sec: 300 },
  { label: '10m', sec: 600 },
];

export const RoomPollPanel: React.FC<RoomPollPanelProps> = ({
  isOpen,
  onClose,
  actorRole,
  isOfflineCanvas,
}) => {
  const { t } = useI18n();
  const rc = t.roomCollab;
  const { user } = useAuth();
  const {
    roomPoll,
    createRoomPoll,
    voteRoomPoll,
    closeRoomPoll,
    sendChatMessage,
    p2pRoom,
  } = useSocket();

  const [creating, setCreating] = useState(false);
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState<string[]>(['', '']);
  const [multiSelect, setMultiSelect] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const [durationSec, setDurationSec] = useState<number | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [announcedPollId, setAnnouncedPollId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const isLocalSolo = isOfflineCanvas && !p2pRoom.active;
  const canEdit = isLocalSolo || p2pRoom.active || canEditRoomCollab(actorRole);
  const canManage = isLocalSolo || (p2pRoom.active ? p2pRoom.role === 'host' : canManageRoomCollab(actorRole));
  const myUserId = user?.id || (p2pRoom.active ? p2pRoom.localPeerId : 'local-artist');

  const resolvedPoll = useMemo(() => resolveRoomPollState(roomPoll, nowMs), [roomPoll, nowMs]);

  useEffect(() => {
    if (!resolvedPoll || resolvedPoll.status !== 'open' || !resolvedPoll.endsAtMs) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [resolvedPoll]);

  // If no poll exists yet and user can create, default to creation form
  useEffect(() => {
    if (isOpen && !resolvedPoll && canEdit) {
      setCreating(true);
    } else if (resolvedPoll && resolvedPoll.status === 'open') {
      setCreating(false);
    }
  }, [isOpen, resolvedPoll?.id, resolvedPoll?.status, canEdit]);

  if (!isOpen) return null;

  const canCloseActivePoll = Boolean(
    resolvedPoll &&
      resolvedPoll.status === 'open' &&
      (canManage || resolvedPoll.createdBy.userId === myUserId)
  );

  const myVotedOptionIds = useMemo(() => {
    if (!resolvedPoll) return new Set<string>();
    const out = new Set<string>();
    for (const opt of resolvedPoll.options) {
      if (opt.voterIds.includes(myUserId)) out.add(opt.id);
    }
    return out;
  }, [resolvedPoll, myUserId]);

  const stats = useMemo(() => (resolvedPoll ? getRoomPollStats(resolvedPoll) : null), [resolvedPoll]);

  const remainingPollSec =
    resolvedPoll && resolvedPoll.status === 'open' && resolvedPoll.endsAtMs
      ? Math.max(0, Math.ceil((resolvedPoll.endsAtMs - nowMs) / 1000))
      : null;

  const handleAddOption = () => {
    if (options.length >= ROOM_POLL_MAX_OPTIONS) return;
    setOptions((prev) => [...prev, '']);
  };

  const handleRemoveOption = (idx: number) => {
    if (options.length <= ROOM_POLL_MIN_OPTIONS) return;
    setOptions((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSubmitCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const q = question.trim().slice(0, ROOM_POLL_MAX_QUESTION_LEN);
    const cleaned = options
      .map((o) => o.trim().slice(0, ROOM_POLL_MAX_OPTION_LEN))
      .filter(Boolean);
    if (!q) {
      setFormError(rc.pollErrorQuestion);
      return;
    }
    if (cleaned.length < ROOM_POLL_MIN_OPTIONS) {
      setFormError(rc.pollErrorOptions);
      return;
    }
    setFormError(null);
    createRoomPoll({
      question: q,
      options: cleaned,
      multiSelect,
      anonymous,
      durationSec,
    });
    setCreating(false);
    setQuestion('');
    setOptions(['', '']);
    setAnnouncedPollId(null);
  };

  const handleToggleVote = (optionId: string) => {
    if (!resolvedPoll || resolvedPoll.status !== 'open' || !canEdit) return;
    if (resolvedPoll.multiSelect) {
      const next = new Set(myVotedOptionIds);
      if (next.has(optionId)) next.delete(optionId);
      else next.add(optionId);
      voteRoomPoll(resolvedPoll.id, Array.from(next));
    } else {
      const next = myVotedOptionIds.has(optionId) ? [] : [optionId];
      voteRoomPoll(resolvedPoll.id, next);
    }
  };

  const handleCloseAndAnnounce = (announce: boolean) => {
    if (!resolvedPoll) return;
    if (resolvedPoll.status === 'open' && canCloseActivePoll) {
      closeRoomPoll(resolvedPoll.id);
    }
    if (announce && !isOfflineCanvas && !p2pRoom.active) {
      sendChatMessage(formatRoomPollSummary({ ...resolvedPoll, status: 'closed' }));
      setAnnouncedPollId(resolvedPoll.id);
    }
  };

  const handleAnnounceOnly = () => {
    if (!resolvedPoll || isOfflineCanvas || p2pRoom.active) return;
    sendChatMessage(formatRoomPollSummary(resolvedPoll));
    setAnnouncedPollId(resolvedPoll.id);
  };

  return (
    <div
      data-testid="room-poll-panel"
      className="fixed right-4 top-16 z-40 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border border-white/15 bg-neutral-950/90 text-neutral-100 shadow-2xl backdrop-blur-xl overflow-hidden"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-white/10 bg-white/[0.04] px-3.5 py-2.5">
        <div className="flex items-center gap-2 min-w-0">
          <BarChart3 className="h-4 w-4 shrink-0 text-indigo-400" />
          <span className="truncate text-xs font-semibold">{rc.pollTitle}</span>
          {resolvedPoll && !creating && (
            <span
              className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                resolvedPoll.status === 'open'
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30'
                  : 'bg-neutral-700/60 text-neutral-300'
              }`}
            >
              {resolvedPoll.status === 'open' ? rc.pollOpen : rc.pollClosed}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {resolvedPoll && !creating && canEdit && (resolvedPoll.status === 'closed' || canManage) && (
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="rounded-md bg-indigo-600/25 px-2 py-1 text-[10px] font-semibold text-indigo-200 hover:bg-indigo-600/40"
            >
              + {rc.newPoll}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label={rc.close}
            className="rounded-md p-1 text-neutral-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="p-3.5 max-h-[70vh] overflow-y-auto space-y-3">
        {creating ? (
          <form onSubmit={handleSubmitCreate} className="space-y-2.5">
            {!canEdit ? (
              <div className="rounded-lg bg-white/5 p-3 text-center text-xs text-neutral-400">
                {rc.readOnlyHint}
              </div>
            ) : (
              <>
                <div>
                  <div className="mb-1 flex items-center justify-between text-[11px] text-neutral-400">
                    <span>{rc.pollQuestionLabel}</span>
                    <span className="tabular-nums">{question.length}/{ROOM_POLL_MAX_QUESTION_LEN}</span>
                  </div>
                  <input
                    type="text"
                    data-testid="room-poll-question-input"
                    value={question}
                    maxLength={ROOM_POLL_MAX_QUESTION_LEN}
                    onChange={(e) => setQuestion(e.target.value)}
                    placeholder={rc.pollQuestionPlaceholder}
                    className="w-full rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs text-neutral-100 placeholder-neutral-500 focus:border-indigo-400/60 focus:outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="text-[11px] text-neutral-400">{rc.pollOptionsLabel}</div>
                  {options.map((opt, idx) => (
                    <div key={idx} className="flex items-center gap-1.5">
                      <input
                        type="text"
                        data-testid={`room-poll-option-input-${idx}`}
                        value={opt}
                        maxLength={ROOM_POLL_MAX_OPTION_LEN}
                        onChange={(e) => {
                          const v = e.target.value;
                          setOptions((prev) => prev.map((item, i) => (i === idx ? v : item)));
                        }}
                        placeholder={rc.pollOptionPlaceholder.replace('{n}', String(idx + 1))}
                        className="flex-1 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs text-neutral-100 placeholder-neutral-500 focus:border-indigo-400/60 focus:outline-none"
                      />
                      {options.length > ROOM_POLL_MIN_OPTIONS && (
                        <button
                          type="button"
                          onClick={() => handleRemoveOption(idx)}
                          aria-label={rc.removeOption}
                          className="rounded-md p-1 text-neutral-400 hover:bg-rose-500/20 hover:text-rose-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                  {options.length < ROOM_POLL_MAX_OPTIONS && (
                    <button
                      type="button"
                      onClick={handleAddOption}
                      className="flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-white/15 py-1 text-[11px] text-neutral-300 hover:border-indigo-400/50 hover:text-indigo-200"
                    >
                      <Plus className="h-3 w-3" />
                      <span>{rc.addOption}</span>
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] text-neutral-300">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={multiSelect}
                      onChange={(e) => setMultiSelect(e.target.checked)}
                      className="rounded border-white/20 bg-white/10 accent-indigo-500"
                    />
                    <span>{rc.multiSelect}</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={anonymous}
                      onChange={(e) => setAnonymous(e.target.checked)}
                      className="rounded border-white/20 bg-white/10 accent-indigo-500"
                    />
                    <span>{rc.anonymous}</span>
                  </label>
                </div>

                <div>
                  <div className="mb-1 flex items-center gap-1 text-[11px] text-neutral-400">
                    <Clock className="h-3 w-3" />
                    <span>{rc.pollDuration}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    {DURATION_CHOICES.map((d) => {
                      const active = durationSec === d.sec;
                      return (
                        <button
                          key={d.sec ?? 'none'}
                          type="button"
                          onClick={() => setDurationSec(d.sec)}
                          className={`flex-1 rounded-md border py-1 text-[10px] font-medium transition ${
                            active
                              ? 'border-indigo-400/60 bg-indigo-500/25 text-indigo-100'
                              : 'border-white/10 bg-white/5 text-neutral-400 hover:text-neutral-200'
                          }`}
                        >
                          {'labelKey' in d && d.labelKey ? rc.noLimit : d.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {formError && (
                  <div className="rounded-lg bg-rose-500/15 border border-rose-400/30 px-2.5 py-1.5 text-[11px] text-rose-200">
                    {formError}
                  </div>
                )}

                <div className="flex items-center gap-1.5 pt-1">
                  {resolvedPoll && (
                    <button
                      type="button"
                      onClick={() => setCreating(false)}
                      className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-neutral-300 hover:bg-white/10"
                    >
                      {rc.cancel}
                    </button>
                  )}
                  <button
                    type="submit"
                    data-testid="room-poll-submit-btn"
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>{rc.launchPoll}</span>
                  </button>
                </div>
              </>
            )}
          </form>
        ) : resolvedPoll && stats ? (
          <div className="space-y-3">
            <div>
              <div className="text-sm font-semibold text-white leading-snug">{resolvedPoll.question}</div>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-neutral-400">
                <span>{rc.createdBy.replace('{name}', resolvedPoll.createdBy.displayName)}</span>
                <span>•</span>
                <span>{resolvedPoll.multiSelect ? rc.multiSelect : rc.singleSelect}</span>
                {resolvedPoll.anonymous && (
                  <>
                    <span>•</span>
                    <span>{rc.anonymous}</span>
                  </>
                )}
                {remainingPollSec !== null && (
                  <>
                    <span>•</span>
                    <span className="font-mono text-amber-300">
                      {Math.floor(remainingPollSec / 60)}:{String(remainingPollSec % 60).padStart(2, '0')}
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="space-y-2">
              {resolvedPoll.options.map((opt) => {
                const selected = myVotedOptionIds.has(opt.id);
                const pct = stats.optionPercents[opt.id] ?? 0;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`room-poll-option-${opt.id}`}
                    disabled={resolvedPoll.status !== 'open' || !canEdit}
                    onClick={() => handleToggleVote(opt.id)}
                    className={`relative w-full overflow-hidden rounded-xl border px-3 py-2 text-left transition disabled:cursor-default ${
                      selected
                        ? 'border-indigo-400/70 bg-indigo-500/15'
                        : 'border-white/10 bg-white/[0.03] hover:border-white/25'
                    }`}
                  >
                    <div
                      className={`pointer-events-none absolute inset-y-0 left-0 transition-all duration-300 ${
                        selected ? 'bg-indigo-500/25' : 'bg-white/10'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                    <div className="relative flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[10px] ${
                            selected
                              ? 'border-indigo-400 bg-indigo-500 text-white'
                              : 'border-white/25 bg-black/30'
                          }`}
                        >
                          {selected && <Check className="h-2.5 w-2.5" />}
                        </span>
                        <span className="truncate text-xs font-medium text-neutral-100">{opt.text}</span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0 font-mono text-[11px] tabular-nums">
                        <span className="text-neutral-300">{opt.voterIds.length}</span>
                        <span className="text-neutral-400">{pct}%</span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="flex items-center justify-between text-[11px] text-neutral-400 border-t border-white/10 pt-2">
              <span>
                {rc.totalVotesSummary
                  .replace('{voters}', String(stats.uniqueVoterCount))
                  .replace('{votes}', String(stats.totalVotes))}
              </span>
              {!canEdit && <span className="text-amber-300/80">{rc.readOnlyBadge}</span>}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {canCloseActivePoll && (
                <button
                  type="button"
                  data-testid="room-poll-close-btn"
                  onClick={() => handleCloseAndAnnounce(true)}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-amber-600/85 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
                >
                  <Lock className="h-3.5 w-3.5" />
                  <span>{rc.endPoll}</span>
                </button>
              )}
              {!isOfflineCanvas && !p2pRoom.active && resolvedPoll.status === 'closed' && (
                <button
                  type="button"
                  onClick={handleAnnounceOnly}
                  disabled={announcedPollId === resolvedPoll.id}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-indigo-400/40 bg-indigo-500/20 px-2.5 py-1.5 text-xs font-medium text-indigo-100 hover:bg-indigo-500/30 disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>{announcedPollId === resolvedPoll.id ? rc.announcedToChat : rc.announceToChat}</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="py-6 text-center space-y-2">
            <div className="text-xs text-neutral-400">{rc.noPollYet}</div>
            {canEdit && (
              <button
                type="button"
                onClick={() => setCreating(true)}
                className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
              >
                + {rc.newPoll}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
