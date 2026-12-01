import React, { useCallback, useEffect, useState } from 'react';
import { CanvasMemberInfo, CanvasModel, AccessMode } from '@atelier/shared';
import { Globe, KeyRound, Lock, Shield, Trash2, UserPlus, X } from 'lucide-react';
import { ApiService } from '../services/api';
import { useI18n } from '../context/I18nContext';

interface RoomAccessModalProps {
  canvas: CanvasModel;
  onClose: () => void;
  onUpdated: (canvas: CanvasModel) => void;
}

export const RoomAccessModal: React.FC<RoomAccessModalProps> = ({ canvas, onClose, onUpdated }) => {
  const { t } = useI18n();
  const initialMode: AccessMode =
    canvas.accessMode === 'whitelist'
      ? 'whitelist'
      : canvas.accessMode === 'password' || canvas.hasPassword
        ? 'password'
        : 'invite';

  const [mode, setMode] = useState<AccessMode>(initialMode);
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
    void loadMembers();
  }, [loadMembers]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);
    if (mode === 'password' && !password.trim() && !canvas.hasPassword) {
      setError(t.canvas.roomAccessPasswordMissing);
      return;
    }
    setSaving(true);
    try {
      const dto: { accessMode: AccessMode; roomPassword?: string | null } = { accessMode: mode };
      if (mode === 'password') {
        if (password.trim()) dto.roomPassword = password.trim();
      } else {
        dto.roomPassword = null;
      }
      const updated = await ApiService.updateCanvas(canvas.id, dto);
      if (mode === 'password' && password.trim()) {
        ApiService.setRoomPassword(canvas.id, password.trim());
      } else if (mode !== 'password') {
        ApiService.setRoomPassword(canvas.id, null);
      }
      onUpdated(updated);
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

  const grouped = Boolean(canvas.group);

  return (
    <div
      className="atelier-modal-backdrop fixed inset-0 z-[75] flex items-center justify-center p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="room-access-title"
      data-room-access-modal={canvas.id}
    >
      <form
        onSubmit={handleSave}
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
          <div className="grid grid-cols-1 gap-2" role="radiogroup" aria-label={t.canvas.roomAccessModeLabel}>
            <button
              type="button"
              role="radio"
              aria-checked={mode === 'invite'}
              data-access-mode-option="invite"
              onClick={() => setMode('invite')}
              className={`flex items-start gap-3 rounded-lg border px-3 py-2.5 text-left transition ${
                mode === 'invite'
                  ? 'border-indigo-500 bg-indigo-600/15 text-white'
                  : 'border-neutral-700/80 bg-neutral-900/60 text-neutral-300 hover:border-neutral-600'
              }`}
            >
              <Globe className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-semibold">{t.canvas.roomAccessPublic}</span>
                <span className="block text-[11px] text-neutral-400">{t.canvas.roomAccessPublicDesc}</span>
              </span>
            </button>

            <button
              type="button"
              role="radio"
              aria-checked={mode === 'password'}
              data-access-mode-option="password"
              disabled={grouped}
              onClick={() => setMode('password')}
              className={`flex items-start gap-3 rounded-lg border px-3 py-2.5 text-left transition disabled:opacity-50 ${
                mode === 'password'
                  ? 'border-indigo-500 bg-indigo-600/15 text-white'
                  : 'border-neutral-700/80 bg-neutral-900/60 text-neutral-300 hover:border-neutral-600'
              }`}
            >
              <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-semibold">{t.canvas.roomAccessPassword}</span>
                <span className="block text-[11px] text-neutral-400">{t.canvas.roomAccessPasswordDesc}</span>
              </span>
            </button>

            <button
              type="button"
              role="radio"
              aria-checked={mode === 'whitelist'}
              data-access-mode-option="whitelist"
              onClick={() => setMode('whitelist')}
              className={`flex items-start gap-3 rounded-lg border px-3 py-2.5 text-left transition ${
                mode === 'whitelist'
                  ? 'border-indigo-500 bg-indigo-600/15 text-white'
                  : 'border-neutral-700/80 bg-neutral-900/60 text-neutral-300 hover:border-neutral-600'
              }`}
            >
              <Lock className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-semibold">{t.canvas.roomAccessWhitelist}</span>
                <span className="block text-[11px] text-neutral-400">{t.canvas.roomAccessWhitelistDesc}</span>
              </span>
            </button>
          </div>

          {mode === 'password' && !grouped && (
            <div className="flex flex-col gap-1.5 rounded-lg border border-neutral-800 bg-neutral-950/50 p-3">
              <label htmlFor="room-access-password-input" className="text-xs font-medium text-neutral-300">
                {t.canvas.roomPasswordLabel}
              </label>
              <input
                id="room-access-password-input"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={canvas.hasPassword ? t.canvas.roomAccessPasswordKeepHint : t.gateway.passwordPlaceholder}
                className="atelier-field h-9 w-full px-3 text-xs"
              />
            </div>
          )}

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
            disabled={saving}
            className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {saving ? t.canvas.verifying : t.common.save}
          </button>
        </div>
      </form>
    </div>
  );
};
