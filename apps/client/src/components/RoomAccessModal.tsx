import React, { useCallback, useEffect, useState } from 'react';
import { CanvasMemberInfo, CanvasModel, AccessMode, PUBLIC_ROOM_TAGS, type RoomVisibility, type RoomDefaultGuestRole, type RoomKnockRequest } from '@atelier/shared';
import { Shield, Trash2, UserPlus, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import { useCloudflareTunnel } from '../context/useCloudflareTunnel';
import { tunnelLobbyPublisher } from '../services/tunnelLobbyPublisher';
import { isLoopbackServer, normalizePublicHttpsOrigin } from '../utils/serverLinks';
import { ApiService } from '../services/api';
import { useI18n } from '../context/I18nContext';

interface RoomAccessModalProps {
  canvas: CanvasModel;
  onClose: () => void;
  onUpdated: (canvas: CanvasModel) => void;
}

const action = 'rounded-lg border border-neutral-700 px-2 py-1.5 text-xs hover:bg-neutral-800 disabled:opacity-50';

export function RoomTags({ tags, onChange }: { tags: string[]; onChange: (tags: string[]) => void }) {
  const p = useI18n().t.publicLobby;
  const [draft, setDraft] = useState('');
  const topic = draft.trim();
  const canAdd = topic.length > 0 && topic.length <= 20 && tags.length < 5 &&
    !tags.some(tag => tag.toLowerCase() === topic.toLowerCase());
  const add = () => {
    if (!canAdd) return;
    onChange([...tags, topic]);
    setDraft('');
  };
  const labels = { free_draw: p.tagFreeDraw, draw_tea: p.tagDrawTea, anim_relay: p.tagAnimRelay, practice: p.tagPractice, spectate: p.tagSpectate };
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1">{p.tagsLabel} · {p.customTopicLimitHint}</legend>
      <div className="flex flex-wrap gap-1">
        {PUBLIC_ROOM_TAGS.map(id => {
          const selected = tags.includes(id);
          return <button key={id} type="button" aria-pressed={selected} disabled={!selected && tags.length >= 5}
            className={action + (selected ? ' bg-indigo-600 text-white' : '')}
            onClick={() => onChange(selected ? tags.filter(tag => tag !== id) : [...tags, id])}>{labels[id]}</button>;
        })}
        {tags.filter(tag => !Object.prototype.hasOwnProperty.call(labels, tag)).map(tag => (
          <button key={tag} type="button" className={action + ' max-w-full bg-indigo-600 text-white [overflow-wrap:anywhere]'}
            onClick={() => onChange(tags.filter(item => item !== tag))}>{tag} ×</button>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <input className="atelier-field min-w-0 flex-1 basis-40 p-2" maxLength={20} disabled={tags.length >= 5}
          value={draft} placeholder={p.customTopicPlaceholder} aria-label={p.customTopicPlaceholder}
          onChange={e => setDraft(e.target.value)} onKeyDown={e => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
            e.preventDefault();
            add();
          }} />
        <button type="button" className={action} disabled={!canAdd} onClick={add}>{p.customTopicAddBtn}</button>
      </div>
    </fieldset>
  );
}

export interface RoomSettings {
  visibility: RoomVisibility;
  tags: string[];
  maxMembers: number;
  defaultGuestRole: RoomDefaultGuestRole;
  requireApproval: boolean;
}

export function roomSettings(canvas?: CanvasModel): RoomSettings {
  return {
    visibility: canvas?.visibility ?? (canvas?.accessMode === 'whitelist' ? 'whitelist' : 'unlisted'),
    tags: canvas?.tags?.slice(0, 5) ?? [],
    maxMembers: canvas?.maxMembers ?? 6,
    defaultGuestRole: canvas?.defaultGuestRole ?? 'editor',
    requireApproval: canvas?.requireApproval ?? false,
  };
}

export function RoomSettingsFields({ value, onChange, creating = false }: {
  value: RoomSettings; onChange: (settings: RoomSettings) => void; creating?: boolean;
}) {
  const p = useI18n().t.publicLobby;
  const patch = (fields: Partial<RoomSettings>) => onChange({ ...value, ...fields });
  const choices = [
    ['unlisted', p.visibilityUnlisted, p.visibilityUnlistedDesc],
    ['public', p.visibilityPublic, p.visibilityPublicDesc],
    ['whitelist', p.visibilityWhitelist, p.visibilityWhitelistDesc],
  ] as const;
  return (
    <div className="space-y-3 text-xs text-neutral-200">
      <fieldset>
        <legend className="mb-1">{p.visibilitySectionTitle}</legend>
        <div className="grid grid-cols-2 gap-2">
          {choices.map(([id, label, hint]) => creating && id === 'whitelist' ? null : (
            <label key={id} data-visibility-option={id} className={action + (value.visibility === id ? ' border-indigo-400 bg-indigo-950' : '') + (id === 'whitelist' ? ' col-span-2' : '')}>
              <input type="radio" name="visibility" checked={value.visibility === id} onChange={() => patch({ visibility: id })} /> {label}
              <span className="mt-1 block text-[11px] text-neutral-400">{hint}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {value.visibility !== 'whitelist' && <>
        <RoomTags tags={value.tags} onChange={tags => patch({ tags })} />
        <div className="flex flex-wrap items-center gap-2">
          {p.maxMembersLabel}
          <input type="range" min={2} max={64} className="min-w-0 flex-1" aria-label={p.maxMembersLabel}
            value={value.maxMembers} onChange={e => patch({ maxMembers: +e.target.value })} />
          <input type="number" required min={2} max={64} aria-label={p.maxMembersLabel} className="atelier-field w-16 p-1"
            value={value.maxMembers || ''} onChange={e => patch({ maxMembers: +e.target.value })} />
        </div>
        <label className="block">{p.entryModeLabel}
          <select className="atelier-field mt-1 w-full p-2" value={Number(value.requireApproval)}
            onChange={e => patch({ requireApproval: e.target.value === '1' })}>
            <option value="0">{p.entryDirect}</option><option value="1">{p.entryApproval} · {p.approvalBadge}</option>
          </select>
        </label>
        <label className="block">{p.defaultRoleLabel}
          <select className="atelier-field mt-1 w-full p-2" value={value.defaultGuestRole}
            onChange={e => patch({ defaultGuestRole: e.target.value === 'editor' ? 'editor' : 'viewer' })}>
            <option value="editor">{p.defaultRoleEditor}</option><option value="viewer">{p.defaultRoleViewer}</option>
          </select>
          <span className="text-neutral-400">{value.defaultGuestRole === 'editor' ? p.defaultRoleEditorDesc : p.defaultRoleViewerDesc}</span>
        </label>
      </>}
    </div>
  );
}

export const RoomAccessModal: React.FC<RoomAccessModalProps> = ({ canvas, onClose, onUpdated }) => {
  const { t } = useI18n();
  const p = t.publicLobby;
  const { user } = useAuth();
  const { members: onlineMembers, serverUrl } = useSocket();
  const { url: tunnelUrl, bridge } = useCloudflareTunnel(true);
  React.useSyncExternalStore(tunnelLobbyPublisher.subscribe, tunnelLobbyPublisher.getSnapshot);
  const publishedUrl = tunnelLobbyPublisher.getPublishedUrl(canvas.id);
  const published = !!publishedUrl;
  const localServer = !serverUrl || isLoopbackServer(serverUrl);
  const builtInUrl = tunnelUrl && (localServer || serverUrl === tunnelUrl)
    ? normalizePublicHttpsOrigin(tunnelUrl) : null;
  const automaticUrl = builtInUrl ?? normalizePublicHttpsOrigin(serverUrl);
  const [savedUrl] = useState(() => {
    if (publishedUrl || tunnelUrl || automaticUrl) return null;
    try { return normalizePublicHttpsOrigin(localStorage.getItem('atelier_public_share_url')); }
    catch { return null; }
  });
  const [customPublishUrl, setCustomPublishUrl] = useState<string | null>(null);
  const inputUrl = customPublishUrl ?? automaticUrl ?? savedUrl ?? '';
  const effectivePublishUrl = inputUrl ? normalizePublicHttpsOrigin(inputUrl) : automaticUrl;
  const invalidPublishUrl = !!inputUrl && !effectivePublishUrl;
  const isUsingBuiltInTunnel = !!builtInUrl && effectivePublishUrl === builtInUrl;
  const [detail, setDetail] = useState(canvas);
  const [settings, setSettings] = useState(() => roomSettings(canvas));
  const [title, setTitle] = useState(canvas.title);
  const [enablePassword, setEnablePassword] = useState(Boolean(canvas.hasPassword));
  const [knocks, setKnocks] = useState<RoomKnockRequest[]>([]);
  const [ready, setReady] = useState(false);
  const [unlisted, setUnlisted] = useState(false);
  const mode: AccessMode = settings.visibility === 'whitelist' ? 'whitelist' : enablePassword ? 'password' : 'invite';
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [members, setMembers] = useState<CanvasMemberInfo[]>([]);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [newUsername, setNewUsername] = useState('');
  const [addingMember, setAddingMember] = useState(false);

  const loadMembers = useCallback(async () => {
    setLoadingMembers(true);
    try {
      const res = await ApiService.getCanvasMembers(canvas.id);
      setMembers(res.members);
    } catch {
      // Ignore if unavailable
    } finally {
      setLoadingMembers(false);
    }
  }, [canvas.id]);

  useEffect(() => {
    let cancelled = false;
    setReady(false);
    setPassword('');
    setUnlisted(false);
    void loadMembers();
    void ApiService.getCanvasKnocks(canvas.id).then(rows => {
      if (!cancelled) setKnocks(rows);
    }).catch(() => { if (!cancelled) setError(p.loadFailed); });
    void ApiService.getCanvas(canvas.id).then(({ canvas: latest }) => {
      if (cancelled) return;
      setDetail(latest);
      setTitle(latest.title);
      setSettings(roomSettings(latest));
      setEnablePassword(Boolean(latest.hasPassword));
      setReady(true);
    }).catch(() => { if (!cancelled) setError(p.loadFailed); });
    return () => { cancelled = true; };
  }, [canvas.id, loadMembers, p.loadFailed]);

  const runAction = async (task: () => Promise<void>, failure: string) => {
    setSaving(true);
    setError(null);
    try { await task(); } catch { setError(failure); } finally { setSaving(false); }
  };

  const resolveKnock = (userId: string, approve: boolean) => runAction(async () => {
    const result = await ApiService.resolveCanvasKnock(canvas.id, userId, approve);
    setKnocks(await ApiService.getCanvasKnocks(canvas.id));
    if (!result.resolved) setError(p.knockResolveFailed);
  }, p.knockResolveFailed);

  const saveSettings = async (publish = false) => {
    if (!ready || saving || !title.trim()) return;
    setError(null);
    if (mode === 'password' && !password.trim() && !detail.hasPassword) {
      setError(t.canvas.roomAccessPasswordMissing);
      return;
    }
    setSaving(true);
    try {
      const updated = await ApiService.updateCanvas(canvas.id, {
        ...settings, title: title.trim(), accessMode: mode,
        ...(mode !== 'password' ? { roomPassword: null } : password.trim() ? { roomPassword: password.trim() } : {}),
      });
      if (mode === 'password' && password.trim()) {
        ApiService.setRoomPassword(canvas.id, password.trim());
      } else if (mode !== 'password' && !detail.group) {
        ApiService.setRoomPassword(canvas.id, null);
      }
      setDetail(updated);
      setPassword('');
      onUpdated(updated);
      if (settings.visibility !== 'public') {
        void tunnelLobbyPublisher.unpublishRoom(canvas.id);
      } else if (publish && effectivePublishUrl) {
        // Saving can outlast a tunnel shutdown or URL rotation.
        if (isUsingBuiltInTunnel && bridge?.getTunnelStatus && (await bridge.getTunnelStatus()).url !== tunnelUrl) {
          setError(p.tunnelNotRunningHint);
          return;
        }
        const ok = await tunnelLobbyPublisher.publishRoom({
          canvas: updated, serverUrl: effectivePublishUrl, fromBuiltInTunnel: isUsingBuiltInTunnel,
          hostName: user?.displayName || canvas.ownerId,
          onlineCount: Math.max(1, onlineMembers.length),
        });
        if (!ok) setError(p.actionFailed);
        else if (localServer && customPublishUrl && !isUsingBuiltInTunnel) {
          try { localStorage.setItem('atelier_public_share_url', effectivePublishUrl); }
          catch { /* Storage may be unavailable even after a successful listing. */ }
        }
        return;
      } else if (tunnelLobbyPublisher.isPublished(canvas.id)) {
        tunnelLobbyPublisher.updateRoomMeta(canvas.id, { canvas: updated });
      }
      onClose();
    } catch (err: any) {
      setError(err?.message || t.canvas.roomAccessSaveFailed);
    } finally {
      setSaving(false);
    }
  };

  const handleAddWhitelistMember = async () => {
    const username = newUsername.trim();
    if (!username || addingMember) return;
    setError(null);
    setAddingMember(true);
    try {
      await ApiService.addCanvasMember(canvas.id, { username, role: 'editor' });
      setNewUsername('');
      await loadMembers();
    } catch (err: any) {
      setError(err?.message || t.canvas.roomWhitelistAddFailed);
    } finally {
      setAddingMember(false);
    }
  };

  const handleRemoveMember = async (userId: string) => {
    setError(null);
    try {
      await ApiService.removeCanvasMember(canvas.id, userId);
      await loadMembers();
    } catch (err: any) {
      setError(err?.message || t.canvas.roomWhitelistRemoveFailed);
    }
  };

  return (
    <div
      className="atelier-modal-backdrop fixed inset-0 z-[75] flex items-center justify-center p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="room-access-title"
      data-room-access-modal={canvas.id}
    >
      <form
        onSubmit={e => { e.preventDefault(); void saveSettings(); }}
        className="atelier-modal max-h-[calc(100dvh-1rem)] w-full max-w-md overflow-y-auto"
      >
        <div className="flex items-center justify-between border-b border-neutral-800 px-5 py-3.5">
          <div className="flex items-center gap-2 min-w-0">
            <Shield className="h-4 w-4 shrink-0 text-indigo-400" />
            <h2 id="room-access-title" className="truncate text-sm font-bold text-white">
              {t.canvas.roomAccessTitle} — {canvas.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.common.close}
            className="atelier-icon-btn h-7 w-7"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-col gap-3 px-5 py-4">
          <fieldset disabled={!ready || saving} className="min-w-0 space-y-3 text-xs text-neutral-200">
            <label className="block">{p.roomTitleLabel}
              <input required maxLength={60} className="atelier-field mt-1 w-full p-2" value={title} onChange={e => setTitle(e.target.value)} />
            </label>
            {detail.visibility === 'public' && (
              <button type="button" data-unlist-now-btn="" className="w-full rounded-lg bg-rose-800 p-2 font-semibold text-white"
                onClick={() => runAction(async () => {
                  const updated = await ApiService.updateCanvas(canvas.id, { visibility: 'unlisted' });
                  void tunnelLobbyPublisher.unpublishRoom(canvas.id);
                  setDetail(prev => ({ ...prev, ...updated }));
                  setSettings(prev => ({ ...prev, visibility: 'unlisted' }));
                  setUnlisted(true);
                  onUpdated(updated);
                }, p.actionFailed)}>{p.unlistNowBtn} · {p.unlistKeepMembersHint}</button>
            )}
            {unlisted && <p role="status" className="text-emerald-300">{p.unlistNowDone} {p.unlistKeepMembersHint}</p>}
            <RoomSettingsFields value={settings} onChange={setSettings} />
            {settings.visibility !== 'whitelist' && <>
              <label className="block"><input type="checkbox" disabled={Boolean(detail.group)} checked={enablePassword} onChange={e => setEnablePassword(e.target.checked)} /> {p.passwordToggleLabel}</label>
              {enablePassword && !detail.group && <input type="password" autoComplete="new-password" aria-label={p.passwordPromptPlaceholder}
                className="atelier-field w-full p-2" value={password} onChange={e => setPassword(e.target.value)}
                placeholder={detail.hasPassword ? t.canvas.roomAccessPasswordKeepHint : p.passwordPromptPlaceholder} />}
            </>}
            {settings.visibility === 'public' && (
              <section className="space-y-2 rounded-lg border border-cyan-800 bg-cyan-950/30 p-3">
                <h3 className="font-semibold text-cyan-100">{p.tunnelPublishTitle}</h3>
                <p>{published || inputUrl || automaticUrl ? p.tunnelPublishDesc : p.tunnelNotRunningHint}</p>
                {publishedUrl ? (
                  <p role="status" className="text-emerald-300">
                    {p.tunnelPublishedBadge}
                    <span className="block truncate" title={publishedUrl}>{p.publishCurrentUrlPrefix} {publishedUrl}</span>
                  </p>
                ) : (
                  <label className="block">{p.publishUrlLabel}
                    <input data-public-publish-url-input="" inputMode="url" autoCapitalize="none" spellCheck={false}
                      className="atelier-field mt-1 w-full min-w-0 p-2" value={inputUrl}
                      placeholder={automaticUrl ?? p.publishUrlPlaceholder} aria-invalid={invalidPublishUrl}
                      onChange={e => setCustomPublishUrl(e.target.value)} />
                    {invalidPublishUrl && <span role="alert" className="block text-red-300">{p.publishUrlInvalidHint}</span>}
                  </label>
                )}
                <button type="button" data-tunnel-publish-btn="" disabled={!published && (!title.trim() || !effectivePublishUrl)}
                  className={action + ' bg-cyan-900'} onClick={() => published
                    ? runAction(() => tunnelLobbyPublisher.unpublishRoom(canvas.id), p.actionFailed)
                    : saveSettings(true)}>
                  {published ? p.tunnelUnpublishBtn : p.tunnelPublishBtn}
                </button>
              </section>
            )}
            {(settings.requireApproval || knocks.length > 0) && <section className="space-y-2">
              <h3>{p.knocksSectionTitle}</h3>
              {!knocks.length && <p className="text-neutral-400">{p.knocksEmpty}</p>}
              {knocks.map(k => <div key={k.userId} className="flex flex-wrap items-center gap-1">
                <span className="min-w-0 flex-1 truncate">{k.displayName} {k.isGuest && p.knockGuestTag}</span>
                <button type="button" className={action} onClick={() => resolveKnock(k.userId, true)}>{p.approveBtn}</button>
                <button type="button" className={action} onClick={() => resolveKnock(k.userId, false)}>{p.rejectBtn}</button>
              </div>)}
            </section>}
            {!!detail.bannedUsers?.length && <section className="space-y-2">
              <h3>{p.bannedSectionTitle}</h3>
              {detail.bannedUsers.map(b => <div key={b.userId} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate">{b.displayName || b.userId}</span>
                <button type="button" className={action} onClick={() => runAction(async () => {
                  const updated = await ApiService.unbanCanvasMember(canvas.id, b.userId);
                  setDetail(updated);
                  onUpdated(updated);
                }, p.unbanFailed)}>{p.unbanBtn}</button>
              </div>)}
            </section>}
          </fieldset>

          {mode === 'whitelist' && (
            <div className="flex flex-col gap-2 rounded-lg border border-neutral-800 bg-neutral-950/50 p-3">
              <span className="text-xs font-medium text-neutral-300">{t.canvas.roomWhitelistMembersTitle}</span>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  data-whitelist-username-input=""
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleAddWhitelistMember();
                    }
                  }}
                  placeholder={t.canvas.roomWhitelistUsernamePlaceholder}
                  className="atelier-field h-8 min-w-0 flex-1 px-2.5 text-xs"
                />
                <button
                  type="button"
                  data-whitelist-add-btn=""
                  disabled={!newUsername.trim() || addingMember}
                  onClick={() => void handleAddWhitelistMember()}
                  className="flex h-8 shrink-0 items-center gap-1 rounded-md bg-indigo-600 px-2.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  {t.canvas.roomWhitelistAdd}
                </button>
              </div>
              <div className="max-h-36 space-y-1 overflow-y-auto">
                {loadingMembers ? (
                  <p className="text-[11px] text-neutral-500">{t.common.loading}</p>
                ) : members.length === 0 ? (
                  <p className="text-[11px] text-neutral-500">{t.canvas.roomWhitelistEmpty}</p>
                ) : (
                  members.map((m) => (
                    <div
                      key={m.userId}
                      data-whitelist-member={m.username}
                      className="flex items-center justify-between gap-2 rounded bg-neutral-900/90 px-2.5 py-1.5 text-xs"
                    >
                      <span className="min-w-0 truncate text-neutral-200">
                        {m.displayName} <span className="text-neutral-500">(@{m.username})</span>
                      </span>
                      {m.userId === canvas.ownerId || m.role === 'owner' ? (
                        <span className="shrink-0 text-[10px] font-semibold text-amber-300">{t.collab.roleOwner}</span>
                      ) : (
                        <button
                          type="button"
                          data-whitelist-remove={m.username}
                          onClick={() => void handleRemoveMember(m.userId)}
                          aria-label={`${t.canvas.roomWhitelistRemove} ${m.username}`}
                          className="atelier-icon-btn h-6 w-6 hover:!text-rose-400"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {error && (
            <p role="alert" className="text-xs text-rose-300">
              {error}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-neutral-800 bg-neutral-950/40 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-neutral-700 px-3.5 py-1.5 text-xs font-medium text-neutral-300 hover:bg-neutral-800"
          >
            {t.common.cancel}
          </button>
          <button
            type="submit"
            data-room-access-save=""
            disabled={!ready || saving || !title.trim()}
            className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {saving ? t.canvas.verifying : t.common.save}
          </button>
        </div>
      </form>
    </div>
  );
};
