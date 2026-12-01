import React, { useState } from 'react';
import { Bookmark, Check, Plus, Trash2, X } from 'lucide-react';
import type { ExportPreset } from '../engine/exportPresets';
import { useI18n } from '../context/I18nContext';

interface ExportPresetsBarProps {
  builtInPresets: readonly ExportPreset[];
  userPresets: readonly ExportPreset[];
  activePresetId: string | null;
  disabled?: boolean;
  onApplyPreset: (preset: ExportPreset) => void;
  onSavePreset: (name: string) => void;
  onDeletePreset: (presetId: string) => void;
}

export const ExportPresetsBar: React.FC<ExportPresetsBarProps> = ({
  builtInPresets,
  userPresets,
  activePresetId,
  disabled = false,
  onApplyPreset,
  onSavePreset,
  onDeletePreset,
}) => {
  const { t } = useI18n();
  const [savingOpen, setSavingOpen] = useState(false);
  const [draftName, setDraftName] = useState('');

  const allPresets = [...builtInPresets, ...userPresets];
  const activePreset = activePresetId ? allPresets.find((p) => p.id === activePresetId) ?? null : null;
  const canDeleteActive = Boolean(activePreset && !activePreset.builtIn);

  const handleSelectChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const id = e.target.value;
    if (!id) return;
    const found = allPresets.find((p) => p.id === id);
    if (found) onApplyPreset(found);
  };

  const handleConfirmSave = (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = draftName.trim();
    if (!trimmed) return;
    onSavePreset(trimmed);
    setDraftName('');
    setSavingOpen(false);
  };

  return (
    <div
      data-testid="export-presets-bar"
      className="rounded-xl border border-indigo-500/30 bg-neutral-900/75 p-2.5 text-xs text-neutral-200"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-1.5 font-semibold text-indigo-200">
          <Bookmark className="h-3.5 w-3.5 shrink-0" />
          <span>{t.export.presetsTitle}</span>
        </span>

        <select
          aria-label={t.export.presetsTitle}
          data-testid="export-preset-select"
          value={activePresetId ?? ''}
          disabled={disabled}
          onChange={handleSelectChange}
          className="min-w-[180px] flex-1 rounded-lg border border-neutral-700 bg-neutral-950 px-2 py-1 text-[11px] text-neutral-100 disabled:opacity-50"
        >
          <option value="">{t.export.presetsPlaceholder}</option>
          {userPresets.length > 0 && (
            <optgroup label={t.export.presetsUserGroup}>
              {userPresets.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.name}
                </option>
              ))}
            </optgroup>
          )}
          <optgroup label={t.export.presetsBuiltInGroup}>
            {builtInPresets.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.name}
              </option>
            ))}
          </optgroup>
        </select>

        {!savingOpen && (
          <button
            type="button"
            disabled={disabled}
            data-testid="export-preset-save-open"
            onClick={() => {
              setDraftName(activePreset && !activePreset.builtIn ? activePreset.name : '');
              setSavingOpen(true);
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/50 bg-indigo-600/20 px-2 py-1 text-[11px] font-medium text-indigo-100 transition hover:bg-indigo-600/35 disabled:opacity-50"
          >
            <Plus className="h-3 w-3" />
            <span>{t.export.presetsSaveButton}</span>
          </button>
        )}

        {canDeleteActive && activePreset && (
          <button
            type="button"
            disabled={disabled}
            data-testid="export-preset-delete"
            onClick={() => onDeletePreset(activePreset.id)}
            title={t.export.presetsDeleteButton}
            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-950/40 px-2 py-1 text-[11px] font-medium text-rose-200 transition hover:bg-rose-900/50 disabled:opacity-50"
          >
            <Trash2 className="h-3 w-3" />
            <span className="sr-only">{t.export.presetsDeleteButton}</span>
          </button>
        )}
      </div>

      {savingOpen && (
        <form onSubmit={handleConfirmSave} className="mt-2 flex flex-wrap items-center gap-1.5">
          <input
            type="text"
            autoFocus
            maxLength={64}
            value={draftName}
            disabled={disabled}
            onChange={(e) => setDraftName(e.target.value)}
            placeholder={t.export.presetsNamePlaceholder}
            data-testid="export-preset-name-input"
            className="min-w-[180px] flex-1 rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-1 text-[11px] text-neutral-100 placeholder:text-neutral-500 focus:border-indigo-400 focus:outline-none"
          />
          <button
            type="submit"
            disabled={disabled || !draftName.trim()}
            data-testid="export-preset-save-confirm"
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/60 bg-emerald-600/25 px-2.5 py-1 text-[11px] font-semibold text-emerald-100 transition hover:bg-emerald-600/40 disabled:opacity-40"
          >
            <Check className="h-3 w-3" />
            <span>{t.export.presetsConfirmSave}</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="export-preset-save-cancel"
            onClick={() => {
              setSavingOpen(false);
              setDraftName('');
            }}
            className="inline-flex items-center justify-center rounded-lg border border-neutral-700 bg-neutral-950 p-1 text-neutral-400 transition hover:text-neutral-200"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </form>
      )}
    </div>
  );
};
