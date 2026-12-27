import { useEffect, useState } from 'react';
import { Brush, DoorOpen, Eye, KeyRound, RefreshCw, Users } from 'lucide-react';
import { PUBLIC_ROOM_TAGS, type PublicRoomSummary } from '@atelier/shared';
import { loadAllLocales } from '../locales';
import { useI18n } from '../context/I18nContext';
import { getEffectiveSignalingUrl } from '../engine/p2p/p2pSettings';
import { fetchP2PPublicRooms } from '../engine/p2p/p2pSignalingClient';
import { ApiService } from '../services/api';
import { OfflineSessionStore } from '../services/offlineStore';

export interface PublicRoomsLobbyProps {
  serverUrl?: string;
  signalingUrl?: string;
  currentNickname: string;
  onNicknameChange?: (name: string) => void;
  isLoggedIn: boolean;
  onJoinServerRoom: (room: PublicRoomSummary, password?: string) => void;
  onJoinP2PRoom: (room: PublicRoomSummary, password?: string) => Promise<void> | void;
  compact?: boolean;
}

const field = 'min-w-0 w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-sm text-white placeholder:text-neutral-400 focus:border-cyan-400';
const badge = 'inline-flex max-w-full items-center gap-1 rounded-md bg-white/5 px-2 py-1 text-xs';
const action = 'w-full rounded-lg bg-cyan-300 px-3 py-2.5 font-semibold text-neutral-950 hover:bg-cyan-200 disabled:bg-neutral-700 disabled:text-neutral-300';
const chip = (selected: boolean) => 'max-w-full whitespace-normal rounded-full border px-3 py-2 text-xs ' + (selected
  ? 'border-cyan-300 bg-cyan-400/15 text-cyan-100'
  : 'border-neutral-700 text-neutral-300 hover:border-neutral-400');

function serverBase(value?: string) {
  if (!value?.trim()) return undefined;
  try {
    const url = new URL(value.trim());
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password && !url.search && !url.hash) {
      return url.href.replace(/\/+$/, '');
    }
  } catch { /* Fall back to the configured server when online. */ }
  return undefined;
}

export function PublicRoomsLobby({
  serverUrl, signalingUrl, currentNickname, onNicknameChange, isLoggedIn,
  onJoinServerRoom, onJoinP2PRoom, compact,
}: PublicRoomsLobbyProps) {
  const t = useI18n().t.publicLobby;
  const [rooms, setRooms] = useState<PublicRoomSummary[]>([]);
  const [query, setQuery] = useState('');
  const [searchScope, setSearchScope] = useState<'all' | 'title' | 'topic'>('all');
  const [aliases, setAliases] = useState<Record<string, string[]>>({});
  const [mode, setMode] = useState<'all' | PublicRoomSummary['mode']>('all');
  const [tag, setTag] = useState('');
  const [available, setAvailable] = useState(false);
  const [noPassword, setNoPassword] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState(false);
  const [refreshId, setRefreshId] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const base = serverBase(serverUrl);
  const useServer = !!base || !OfflineSessionStore.isOfflineMode();
  const signal = getEffectiveSignalingUrl(signalingUrl);

  useEffect(() => {
    let current = true;
    setLoading(true);
    setFailed(false);
    setJoinError(false);
    setRooms([]);
    // Filter locally so both sources support translated tags without a request per keystroke.
    async function load(fetchRooms: () => Promise<PublicRoomSummary[]>) {
      try {
        const result = await fetchRooms();
        if (current && Array.isArray(result)) {
          setRooms(prev => [...prev, ...result].sort((a, b) =>
            b.onlineCount - a.onlineCount || b.updatedAt - a.updatedAt));
        }
      } catch {
        if (current) setFailed(true);
      }
    }
    void Promise.all([
      useServer && load(() => ApiService.getPublicRooms({}, base)),
      signal && load(() => fetchP2PPublicRooms(signal)),
    ]).then(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [base, useServer, signal, refreshId]);

  useEffect(() => {
    if (!refreshId) return;
    const timer = setInterval(() => {
      const left = Math.max(0, Math.ceil((refreshId + 3000 - Date.now()) / 1000));
      setSeconds(left);
      if (!left) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [refreshId]);

  const labels = new Map<string, string>([
    ['free_draw', t.tagFreeDraw], ['draw_tea', t.tagDrawTea], ['anim_relay', t.tagAnimRelay],
    ['practice', t.tagPractice], ['spectate', t.tagSpectate],
  ]);
  const tagLabel = (id: string) => labels.get(id) ?? id;
  const topics = Array.from(new Set([...PUBLIC_ROOM_TAGS, ...rooms.flatMap(room => room.tags)]));
  useEffect(() => {
    if (tag && !loading && !rooms.some(room => room.tags.includes(tag)) && !PUBLIC_ROOM_TAGS.some(id => id === tag)) setTag('');
  }, [rooms, loading, tag]);
  const keyword = query.trim().toLowerCase();
  const needsAliases = Boolean(keyword) && searchScope !== 'title';
  useEffect(() => {
    if (!needsAliases || aliases.free_draw) return;
    let current = true;
    void loadAllLocales().then(locales => {
      const labels = Object.values(locales).map(locale => locale.publicLobby);
      if (current) setAliases({
        free_draw: labels.map(p => p.tagFreeDraw), draw_tea: labels.map(p => p.tagDrawTea),
        anim_relay: labels.map(p => p.tagAnimRelay), practice: labels.map(p => p.tagPractice),
        spectate: labels.map(p => p.tagSpectate),
      });
    }).catch(() => { /* Current language and custom topics remain searchable offline. */ });
    return () => { current = false; };
  }, [needsAliases, aliases]);
  const matches = (value: string) => value.toLowerCase().includes(keyword);
  const visible = rooms.filter(room =>
    (mode === 'all' || mode === room.mode) &&
    (!tag || room.tags.includes(tag)) &&
    (!available || room.onlineCount < room.maxMembers) &&
    (!noPassword || !room.hasPassword) &&
    (!keyword || (searchScope !== 'topic' && matches(room.title)) ||
      (searchScope !== 'title' && room.tags.some(id =>
        matches(id) || matches(tagLabel(id)) || (labels.has(id) && aliases[id]?.some(matches))))));

  async function join(room: PublicRoomSummary, password?: string) {
    if (joining || room.onlineCount >= room.maxMembers) return;
    setJoining(true);
    setJoinError(false);
    try {
      if (room.mode === 'p2p') await onJoinP2PRoom(room, password);
      else if (password !== undefined) onJoinServerRoom(room, password);
      else onJoinServerRoom(room);
    } catch {
      setJoinError(true);
    } finally {
      setJoining(false);
    }
  }

  return (
    <section aria-label={t.title} className={`min-w-0 w-full space-y-3 text-sm text-neutral-200 [overflow-wrap:anywhere] ${compact ? 'p-2' : 'p-4'}`}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          {!compact && <h2 className="text-lg font-semibold text-white">{t.title}</h2>}
          {!compact && <p className="text-xs text-neutral-400">{t.subtitle}</p>}
        </div>
        <button type="button" disabled={seconds > 0} className="inline-flex items-center gap-2 rounded-lg border border-neutral-700 px-3 py-2 hover:border-cyan-400 disabled:opacity-60"
          onClick={() => {
            if (seconds) return;
            setSeconds(3);
            setRefreshId(Date.now());
          }}>
          <RefreshCw size={15} aria-hidden />
          {seconds ? t.refreshCooldown.replace('{seconds}', String(seconds)) : t.refresh}
        </button>
      </header>
      {!isLoggedIn && onNicknameChange && (
        <label className="flex items-center gap-3">
          <span className="shrink-0">{t.nicknameLabel}</span>
          <input className={field} value={currentNickname} placeholder={t.nicknamePlaceholder}
            onChange={e => onNicknameChange(e.target.value)} />
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        {(['all', 'title', 'topic'] as const).map(scope => (
          <button type="button" key={scope} aria-pressed={scope === searchScope}
            className={chip(scope === searchScope)} onClick={() => setSearchScope(scope)}>
            {scope === 'all' ? t.searchScopeAll : scope === 'title' ? t.searchScopeTitle : t.searchScopeTopic}
          </button>
        ))}
      </div>
      <input type="search" aria-label={t.searchPlaceholder} className={field} placeholder={t.searchPlaceholder}
        value={query} onChange={e => setQuery(e.target.value)} />
      <div className="flex flex-wrap gap-2">
        {(['all', 'server', 'tunnel', 'p2p'] as const).map(id => (
          <button key={id} type="button" className={chip(mode === id)} aria-pressed={mode === id} onClick={() => setMode(id)}>
            {id === 'all' ? t.filterModeAll : id === 'server' ? t.filterModeServer : id === 'tunnel' ? t.filterModeTunnel : t.filterModeP2P}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label={t.tagsLabel}>
        {['', ...topics].map(id => (
          <button key={id} type="button" className={chip(tag === id)} aria-pressed={tag === id} onClick={() => setTag(id)}>
            {id ? tagLabel(id) : t.filterAllTags}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs accent-cyan-400">
        <label className="flex items-center gap-2 py-1">
          <input type="checkbox" checked={available} onChange={e => setAvailable(e.target.checked)} />{t.filterAvailableOnly}
        </label>
        <label className="flex items-center gap-2 py-1">
          <input type="checkbox" checked={noPassword} onChange={e => setNoPassword(e.target.checked)} />{t.filterNoPasswordOnly}
        </label>
      </div>
      <div role="status" className="text-xs text-neutral-400">
        {loading && <p>{t.loading}</p>}
        {failed && <p className="text-amber-300">{t.loadFailed}</p>}
        {!signal && mode !== 'server' && <p>{t.p2pUnavailableHint}</p>}
        {joinError && <p className="text-rose-300">{t.actionFailed}</p>}
        {!loading && !visible.length && (
          <div className="py-6 text-center">
            <h3 className="mb-1 text-sm text-neutral-200">{t.emptyTitle}</h3>
            <p>{t.emptyHint}</p>
          </div>
        )}
      </div>
      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 18rem), 1fr))' }}>
        {visible.map(room => (
          <RoomCard key={[room.mode, room.serverUrl, room.id].join(':')} room={room} tagLabel={tagLabel} joining={joining} join={join} />
        ))}
      </div>
    </section>
  );
}

function RoomCard({ room, tagLabel, joining, join }: {
  room: PublicRoomSummary;
  tagLabel: (id: string) => string;
  joining: boolean;
  join: (room: PublicRoomSummary, password?: string) => Promise<void>;
}) {
  const t = useI18n().t.publicLobby;
  const [prompt, setPrompt] = useState(false);
  const direct = room.mode === 'p2p';
  const full = room.onlineCount >= room.maxMembers;
  const needsPassword = room.hasPassword;
  return (
    <article data-public-room-card={room.id} data-room-mode={room.mode}
      className="flex min-w-0 flex-col gap-3 rounded-2xl border border-neutral-700 bg-neutral-900 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={badge + (direct ? ' text-cyan-200' : ' text-violet-200')}>
          {direct ? t.modeP2PBadge : room.mode === 'tunnel' ? t.modeTunnelBadge : t.modeServerBadge}
        </span>
        <span className="inline-flex items-center gap-1 text-xs tabular-nums">
          <Users size={14} aria-hidden />
          {t.membersCount.replace('{online}', String(room.onlineCount)).replace('{max}', String(room.maxMembers))}
        </span>
      </div>
      <div>
        <h3 className="text-base font-semibold text-white">{room.title}</h3>
        <p className="text-xs text-neutral-400">
          {t.ownerPrefix} {room.ownerName} · {t.canvasSizeLabel.replace('{w}', String(room.width)).replace('{h}', String(room.height))}
        </p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {room.tags.map(id => <span key={id} className={badge}>#{tagLabel(id)}</span>)}
        {room.hasPassword && <span className={badge}><KeyRound size={13} aria-hidden />{t.passwordBadge}</span>}
        {room.requireApproval && <span className={badge}><DoorOpen size={13} aria-hidden />{t.approvalBadge}</span>}
        {room.defaultGuestRole === 'viewer'
          ? <span className={badge}><Eye size={13} aria-hidden />{t.viewerOnlyBadge}</span>
          : <span className={badge}><Brush size={13} aria-hidden />{t.canDrawBadge}</span>}
      </div>
      {direct && <p className="text-xs text-cyan-200/80">{t.p2pHostLeaveHint}</p>}
      <div className="mt-auto">
        {prompt && needsPassword && !full ? (
          <form className="space-y-2" onSubmit={e => {
            e.preventDefault();
            const password = new FormData(e.currentTarget).get('password');
            if (typeof password === 'string' && password) void join(room, password);
          }}>
            <label className="block text-xs">{t.passwordPromptTitle}
              <input name="password" className={field + ' mt-1'} type="password" required autoFocus
                placeholder={t.passwordPromptPlaceholder} onKeyDown={e => { if (e.key === 'Escape') setPrompt(false); }} />
            </label>
            <button type="submit" disabled={joining} className={action}>{t.joinConfirm}</button>
          </form>
        ) : (
          <button type="button" disabled={full || joining} className={action}
            onClick={() => needsPassword ? setPrompt(true) : void join(room)}>
            {full ? t.fullBadge : room.requireApproval ? t.knockBtn : t.joinBtn}
          </button>
        )}
      </div>
    </article>
  );
}

export default PublicRoomsLobby;
