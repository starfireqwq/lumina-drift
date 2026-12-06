/**
 * Phase 3.1: 多人繪茶房懸浮計時器與即時投票（Room Timer & Poll）
 * 共享型別定義、長度／數量限制與純函式狀態機（供 Server、P2P Host 與單機模式共用）
 */

export const ROOM_TIMER_MAX_TITLE_LEN = 60;
export const ROOM_TIMER_MIN_DURATION_SEC = 10;
export const ROOM_TIMER_MAX_DURATION_SEC = 180 * 60; // 180 分鐘

export const ROOM_POLL_MAX_QUESTION_LEN = 60;
export const ROOM_POLL_MIN_OPTIONS = 2;
export const ROOM_POLL_MAX_OPTIONS = 6;
export const ROOM_POLL_MAX_OPTION_LEN = 40;
export const ROOM_POLL_MAX_DURATION_SEC = 180 * 60;

export interface RoomCollabActor {
  userId: string;
  displayName: string;
}

export type RoomTimerStatus = 'idle' | 'running' | 'paused' | 'finished';

export interface RoomTimerState {
  id: string;
  title: string;
  durationSec: number;
  status: RoomTimerStatus;
  endsAtMs: number | null;
  remainingSec: number;
  startedBy: RoomCollabActor;
  soundEnabled?: boolean;
  updatedAtMs?: number;
}

export type RoomTimerAction = 'start' | 'pause' | 'resume' | 'reset' | 'clear';

export interface RoomTimerUpdatePayload {
  canvasId: string;
  action: RoomTimerAction;
  title?: string;
  durationSec?: number;
  soundEnabled?: boolean;
}

export interface RoomPollOption {
  id: string;
  text: string;
  voterIds: string[];
}

export type RoomPollStatus = 'open' | 'closed';

export interface RoomPollState {
  id: string;
  question: string;
  options: RoomPollOption[];
  multiSelect: boolean;
  anonymous: boolean;
  status: RoomPollStatus;
  createdBy: RoomCollabActor;
  createdAtMs: number;
  endsAtMs: number | null;
}

export interface RoomPollCreatePayload {
  canvasId: string;
  question: string;
  options: string[];
  multiSelect?: boolean;
  anonymous?: boolean;
  durationSec?: number | null;
}

export interface RoomPollVotePayload {
  canvasId: string;
  pollId: string;
  optionIds: string[];
}

export interface RoomPollClosePayload {
  canvasId: string;
  pollId: string;
}

export interface RoomCollabMutationResult<T> {
  ok: boolean;
  state: T;
  errorCode?: string;
  errorMessage?: string;
}

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function defaultId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeRoomTimerTitle(raw: unknown): string {
  return sanitizeText(raw, ROOM_TIMER_MAX_TITLE_LEN);
}

export function clampRoomTimerDurationSec(raw: unknown, fallback = 30 * 60): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.max(ROOM_TIMER_MIN_DURATION_SEC, Math.min(ROOM_TIMER_MAX_DURATION_SEC, Math.round(num)));
}

export function computeTimerRemainingSec(timer: RoomTimerState, nowMs = Date.now()): number {
  if (timer.status === 'running' && typeof timer.endsAtMs === 'number' && Number.isFinite(timer.endsAtMs)) {
    return Math.max(0, Math.ceil((timer.endsAtMs - nowMs) / 1000));
  }
  if (timer.status === 'finished') return 0;
  return Math.max(0, Math.round(timer.remainingSec));
}

export function resolveRoomTimerState(
  timer: RoomTimerState | null | undefined,
  nowMs = Date.now()
): RoomTimerState | null {
  if (!timer) return null;
  if (timer.status === 'running') {
    const remainingSec = computeTimerRemainingSec(timer, nowMs);
    if (remainingSec <= 0) {
      return {
        ...timer,
        status: 'finished',
        endsAtMs: null,
        remainingSec: 0,
        updatedAtMs: nowMs,
      };
    }
    return {
      ...timer,
      remainingSec,
    };
  }
  return timer;
}

export function normalizeRoomTimerState(raw: unknown, nowMs = Date.now()): RoomTimerState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const status = obj.status;
  if (status !== 'idle' && status !== 'running' && status !== 'paused' && status !== 'finished') {
    return null;
  }
  const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 64) : defaultId('timer');
  const durationSec = clampRoomTimerDurationSec(obj.durationSec, 30 * 60);
  const rawRem = Number(obj.remainingSec);
  const remainingSec = Number.isFinite(rawRem)
    ? Math.max(0, Math.min(ROOM_TIMER_MAX_DURATION_SEC, Math.round(rawRem)))
    : durationSec;
  const endsAtMs =
    status === 'running' && typeof obj.endsAtMs === 'number' && Number.isFinite(obj.endsAtMs)
      ? obj.endsAtMs
      : null;
  const sb = (obj.startedBy && typeof obj.startedBy === 'object' ? obj.startedBy : {}) as Record<string, unknown>;
  const startedBy: RoomCollabActor = {
    userId: typeof sb.userId === 'string' && sb.userId.trim() ? sb.userId.trim().slice(0, 64) : 'unknown',
    displayName: sanitizeText(sb.displayName, 40) || 'Member',
  };
  return resolveRoomTimerState(
    {
      id,
      title: normalizeRoomTimerTitle(obj.title),
      durationSec,
      status,
      endsAtMs,
      remainingSec,
      startedBy,
      soundEnabled: obj.soundEnabled === undefined ? true : Boolean(obj.soundEnabled),
      updatedAtMs: typeof obj.updatedAtMs === 'number' && Number.isFinite(obj.updatedAtMs) ? obj.updatedAtMs : nowMs,
    },
    nowMs
  );
}

export function applyRoomTimerAction(params: {
  current: RoomTimerState | null;
  action: RoomTimerAction;
  actor: RoomCollabActor;
  canEdit: boolean;
  canManage: boolean;
  title?: string;
  durationSec?: number;
  soundEnabled?: boolean;
  nowMs?: number;
  idGen?: () => string;
}): RoomCollabMutationResult<RoomTimerState | null> {
  const nowMs = params.nowMs ?? Date.now();
  const current = resolveRoomTimerState(params.current, nowMs);

  if (!params.canEdit) {
    return {
      ok: false,
      state: current,
      errorCode: 'PERMISSION_DENIED',
      errorMessage: '目前身分無法操作房間計時器',
    };
  }

  const isStarter = Boolean(current && current.startedBy.userId === params.actor.userId);
  const canControlExisting = params.canManage || isStarter;

  switch (params.action) {
    case 'start': {
      if (current && (current.status === 'running' || current.status === 'paused') && !canControlExisting) {
        return {
          ok: false,
          state: current,
          errorCode: 'TIMER_BUSY',
          errorMessage: '計時器正在進行中，僅發起者或房主／管理員可覆寫',
        };
      }
      const durationSec = clampRoomTimerDurationSec(params.durationSec ?? current?.durationSec ?? 30 * 60);
      const title =
        params.title !== undefined ? normalizeRoomTimerTitle(params.title) : (current?.title ?? '');
      const next: RoomTimerState = {
        id: params.idGen ? params.idGen() : defaultId('timer'),
        title,
        durationSec,
        status: 'running',
        endsAtMs: nowMs + durationSec * 1000,
        remainingSec: durationSec,
        startedBy: {
          userId: params.actor.userId,
          displayName: sanitizeText(params.actor.displayName, 40) || 'Member',
        },
        soundEnabled: params.soundEnabled ?? current?.soundEnabled ?? true,
        updatedAtMs: nowMs,
      };
      return { ok: true, state: next };
    }

    case 'pause': {
      if (!current || current.status !== 'running') {
        return { ok: false, state: current, errorCode: 'INVALID_STATE', errorMessage: '目前沒有計時中的計時器' };
      }
      if (!canControlExisting) {
        return {
          ok: false,
          state: current,
          errorCode: 'PERMISSION_DENIED',
          errorMessage: '僅發起者或房主／管理員可暫停計時器',
        };
      }
      const remainingSec = computeTimerRemainingSec(current, nowMs);
      if (remainingSec <= 0) {
        return {
          ok: true,
          state: { ...current, status: 'finished', endsAtMs: null, remainingSec: 0, updatedAtMs: nowMs },
        };
      }
      return {
        ok: true,
        state: {
          ...current,
          status: 'paused',
          endsAtMs: null,
          remainingSec,
          updatedAtMs: nowMs,
        },
      };
    }

    case 'resume': {
      if (!current || current.status !== 'paused') {
        return { ok: false, state: current, errorCode: 'INVALID_STATE', errorMessage: '目前沒有已暫停的計時器' };
      }
      if (!canControlExisting) {
        return {
          ok: false,
          state: current,
          errorCode: 'PERMISSION_DENIED',
          errorMessage: '僅發起者或房主／管理員可繼續計時器',
        };
      }
      const remainingSec = Math.max(1, Math.round(current.remainingSec));
      return {
        ok: true,
        state: {
          ...current,
          status: 'running',
          endsAtMs: nowMs + remainingSec * 1000,
          remainingSec,
          updatedAtMs: nowMs,
        },
      };
    }

    case 'reset': {
      if (!current) {
        return { ok: false, state: null, errorCode: 'INVALID_STATE', errorMessage: '尚未啟動計時器' };
      }
      if (!canControlExisting) {
        return {
          ok: false,
          state: current,
          errorCode: 'PERMISSION_DENIED',
          errorMessage: '僅發起者或房主／管理員可重設計時器',
        };
      }
      const durationSec = params.durationSec !== undefined
        ? clampRoomTimerDurationSec(params.durationSec, current.durationSec)
        : current.durationSec;
      return {
        ok: true,
        state: {
          ...current,
          title: params.title !== undefined ? normalizeRoomTimerTitle(params.title) : current.title,
          durationSec,
          status: 'idle',
          endsAtMs: null,
          remainingSec: durationSec,
          updatedAtMs: nowMs,
        },
      };
    }

    case 'clear': {
      if (!current) {
        return { ok: true, state: null };
      }
      if (!canControlExisting) {
        return {
          ok: false,
          state: current,
          errorCode: 'PERMISSION_DENIED',
          errorMessage: '僅發起者或房主／管理員可結束並清除計時器',
        };
      }
      return { ok: true, state: null };
    }

    default:
      return { ok: false, state: current, errorCode: 'INVALID_ACTION', errorMessage: '無效的計時器動作' };
  }
}

export function resolveRoomPollState(
  poll: RoomPollState | null | undefined,
  nowMs = Date.now()
): RoomPollState | null {
  if (!poll) return null;
  if (poll.status === 'open' && typeof poll.endsAtMs === 'number' && Number.isFinite(poll.endsAtMs) && nowMs >= poll.endsAtMs) {
    return {
      ...poll,
      status: 'closed',
    };
  }
  return poll;
}

export function normalizeRoomPollState(raw: unknown, nowMs = Date.now()): RoomPollState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const question = sanitizeText(obj.question, ROOM_POLL_MAX_QUESTION_LEN);
  if (!question) return null;
  if (!Array.isArray(obj.options)) return null;

  const options: RoomPollOption[] = [];
  const seenOptIds = new Set<string>();
  for (let i = 0; i < obj.options.length && options.length < ROOM_POLL_MAX_OPTIONS; i++) {
    const item = obj.options[i];
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const text = sanitizeText(o.text, ROOM_POLL_MAX_OPTION_LEN);
    if (!text) continue;
    let id = typeof o.id === 'string' && o.id.trim() ? o.id.trim().slice(0, 40) : `opt_${i + 1}`;
    if (seenOptIds.has(id)) id = `opt_${i + 1}_${options.length}`;
    seenOptIds.add(id);
    const voterSet = new Set<string>();
    if (Array.isArray(o.voterIds)) {
      for (const vid of o.voterIds) {
        if (typeof vid === 'string' && vid.trim()) {
          voterSet.add(vid.trim().slice(0, 64));
        }
      }
    }
    options.push({ id, text, voterIds: Array.from(voterSet) });
  }
  if (options.length < ROOM_POLL_MIN_OPTIONS) return null;

  const multiSelect = Boolean(obj.multiSelect);
  // Enforce single-select invariant during normalization as well
  if (!multiSelect) {
    const seenVoters = new Set<string>();
    for (const opt of options) {
      opt.voterIds = opt.voterIds.filter((vid) => {
        if (seenVoters.has(vid)) return false;
        seenVoters.add(vid);
        return true;
      });
    }
  }

  const cb = (obj.createdBy && typeof obj.createdBy === 'object' ? obj.createdBy : {}) as Record<string, unknown>;
  const status: RoomPollStatus = obj.status === 'closed' ? 'closed' : 'open';
  const createdAtMs = typeof obj.createdAtMs === 'number' && Number.isFinite(obj.createdAtMs) ? obj.createdAtMs : nowMs;
  const endsAtMs = typeof obj.endsAtMs === 'number' && Number.isFinite(obj.endsAtMs) ? obj.endsAtMs : null;

  return resolveRoomPollState(
    {
      id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 64) : defaultId('poll'),
      question,
      options,
      multiSelect,
      anonymous: Boolean(obj.anonymous),
      status,
      createdBy: {
        userId: typeof cb.userId === 'string' && cb.userId.trim() ? cb.userId.trim().slice(0, 64) : 'unknown',
        displayName: sanitizeText(cb.displayName, 40) || 'Member',
      },
      createdAtMs,
      endsAtMs,
    },
    nowMs
  );
}

export function createRoomPoll(params: {
  current: RoomPollState | null;
  question: string;
  options: string[];
  multiSelect?: boolean;
  anonymous?: boolean;
  durationSec?: number | null;
  actor: RoomCollabActor;
  canEdit: boolean;
  canManage: boolean;
  nowMs?: number;
  idGen?: () => string;
}): RoomCollabMutationResult<RoomPollState | null> {
  const nowMs = params.nowMs ?? Date.now();
  const current = resolveRoomPollState(params.current, nowMs);

  if (!params.canEdit) {
    return {
      ok: false,
      state: current,
      errorCode: 'PERMISSION_DENIED',
      errorMessage: '目前身分無法發起投票',
    };
  }

  // 若已有進行中的投票，僅原發起者或房主／管理員可覆蓋新投票
  if (current && current.status === 'open' && !params.canManage && current.createdBy.userId !== params.actor.userId) {
    return {
      ok: false,
      state: current,
      errorCode: 'POLL_ALREADY_OPEN',
      errorMessage: '目前已有進行中的投票，請待結束或由房主／管理員關閉後再發起',
    };
  }

  const question = sanitizeText(params.question, ROOM_POLL_MAX_QUESTION_LEN);
  if (!question) {
    return {
      ok: false,
      state: current,
      errorCode: 'INVALID_QUESTION',
      errorMessage: '投票題目不可為空',
    };
  }

  const cleanOptions: RoomPollOption[] = [];
  if (Array.isArray(params.options)) {
    for (let i = 0; i < params.options.length && cleanOptions.length < ROOM_POLL_MAX_OPTIONS; i++) {
      const text = sanitizeText(params.options[i], ROOM_POLL_MAX_OPTION_LEN);
      if (!text) continue;
      cleanOptions.push({
        id: `opt_${cleanOptions.length + 1}`,
        text,
        voterIds: [],
      });
    }
  }

  if (cleanOptions.length < ROOM_POLL_MIN_OPTIONS) {
    return {
      ok: false,
      state: current,
      errorCode: 'INVALID_OPTIONS',
      errorMessage: `投票至少需要 ${ROOM_POLL_MIN_OPTIONS} 個有效選項`,
    };
  }

  let endsAtMs: number | null = null;
  if (typeof params.durationSec === 'number' && Number.isFinite(params.durationSec) && params.durationSec > 0) {
    const clampedSec = Math.max(
      ROOM_TIMER_MIN_DURATION_SEC,
      Math.min(ROOM_POLL_MAX_DURATION_SEC, Math.round(params.durationSec))
    );
    endsAtMs = nowMs + clampedSec * 1000;
  }

  const next: RoomPollState = {
    id: params.idGen ? params.idGen() : defaultId('poll'),
    question,
    options: cleanOptions,
    multiSelect: Boolean(params.multiSelect),
    anonymous: Boolean(params.anonymous),
    status: 'open',
    createdBy: {
      userId: params.actor.userId,
      displayName: sanitizeText(params.actor.displayName, 40) || 'Member',
    },
    createdAtMs: nowMs,
    endsAtMs,
  };

  return { ok: true, state: next };
}

export function applyRoomPollVote(params: {
  current: RoomPollState | null;
  pollId: string;
  voterId: string;
  optionIds: string[];
  canVote: boolean;
  nowMs?: number;
}): RoomCollabMutationResult<RoomPollState | null> {
  const nowMs = params.nowMs ?? Date.now();
  const current = resolveRoomPollState(params.current, nowMs);

  if (!params.canVote || !params.voterId) {
    return {
      ok: false,
      state: current,
      errorCode: 'PERMISSION_DENIED',
      errorMessage: '唯讀訪客無法參與投票',
    };
  }
  if (!current || current.id !== params.pollId) {
    return {
      ok: false,
      state: current,
      errorCode: 'POLL_NOT_FOUND',
      errorMessage: '找不到對應的投票',
    };
  }
  if (current.status !== 'open') {
    return {
      ok: false,
      state: current,
      errorCode: 'POLL_CLOSED',
      errorMessage: '投票已結束',
    };
  }

  const validOptionIdSet = new Set(current.options.map((o) => o.id));
  const uniqueSelected: string[] = [];
  if (Array.isArray(params.optionIds)) {
    for (const rawId of params.optionIds) {
      if (typeof rawId !== 'string') continue;
      if (!validOptionIdSet.has(rawId)) continue;
      if (!uniqueSelected.includes(rawId)) {
        uniqueSelected.push(rawId);
      }
    }
  }

  const effectiveSelected = current.multiSelect ? uniqueSelected : uniqueSelected.slice(0, 1);
  const selectedSet = new Set(effectiveSelected);

  // 防重複灌票：每個選項先移除該 voterId，再僅於本次選擇的選項內補回單一 voterId
  const nextOptions: RoomPollOption[] = current.options.map((opt) => {
    const deduped = new Set<string>();
    for (const vid of opt.voterIds) {
      if (vid !== params.voterId) deduped.add(vid);
    }
    if (selectedSet.has(opt.id)) {
      deduped.add(params.voterId);
    }
    return {
      ...opt,
      voterIds: Array.from(deduped),
    };
  });

  return {
    ok: true,
    state: {
      ...current,
      options: nextOptions,
    },
  };
}

export function closeRoomPoll(params: {
  current: RoomPollState | null;
  pollId?: string;
  actorUserId: string;
  canManage: boolean;
  nowMs?: number;
}): RoomCollabMutationResult<RoomPollState | null> {
  const nowMs = params.nowMs ?? Date.now();
  const current = resolveRoomPollState(params.current, nowMs);

  if (!current) {
    return { ok: false, state: null, errorCode: 'POLL_NOT_FOUND', errorMessage: '目前沒有投票' };
  }
  if (params.pollId && current.id !== params.pollId) {
    return { ok: false, state: current, errorCode: 'POLL_NOT_FOUND', errorMessage: '找不到對應的投票' };
  }
  if (!params.canManage && current.createdBy.userId !== params.actorUserId) {
    return {
      ok: false,
      state: current,
      errorCode: 'PERMISSION_DENIED',
      errorMessage: '僅發起者或房主／管理員可結束投票',
    };
  }
  return {
    ok: true,
    state: {
      ...current,
      status: 'closed',
    },
  };
}

export function getRoomPollStats(poll: RoomPollState): {
  totalVotes: number;
  uniqueVoterCount: number;
  optionPercents: Record<string, number>;
} {
  const uniqueVoters = new Set<string>();
  let totalVotes = 0;
  for (const opt of poll.options) {
    totalVotes += opt.voterIds.length;
    for (const v of opt.voterIds) uniqueVoters.add(v);
  }
  const denom = poll.multiSelect ? Math.max(1, uniqueVoters.size) : Math.max(1, totalVotes);
  const optionPercents: Record<string, number> = {};
  for (const opt of poll.options) {
    optionPercents[opt.id] = totalVotes === 0 ? 0 : Math.round((opt.voterIds.length / denom) * 100);
  }
  return {
    totalVotes,
    uniqueVoterCount: uniqueVoters.size,
    optionPercents,
  };
}

export function formatRoomPollSummary(poll: RoomPollState): string {
  const { totalVotes, uniqueVoterCount, optionPercents } = getRoomPollStats(poll);
  const ranked = [...poll.options].sort((a, b) => b.voterIds.length - a.voterIds.length);
  const lines = ranked.map(
    (opt, idx) => `${idx + 1}. ${opt.text} — ${opt.voterIds.length} (${optionPercents[opt.id]}%)`
  );
  return `[Poll] ${poll.question} (${uniqueVoterCount} / ${totalVotes})\n${lines.join('\n')}`;
}
