/**
 * 工作區預設集: switch the dock arrangement between the 4 built-in workspaces and the painter's own,
 * save the current layout, restore the default one and move workspaces in and out as
 * .lumina-workspace.json files (only the panel layout is read from a file).
 */
import { pickable } from '../utils/webApp';
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Check, Clapperboard, Download, LayoutDashboard, MessagesSquare, Palette, PanelsTopLeft, RotateCcw, Save, Trash2, Upload } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { AtelierModal, modalButton } from './AtelierModal';
import {
  BUILTIN_WORKSPACE_IDS,
  WORKSPACE_FILE_EXTENSION,
  WORKSPACE_NAME_MAX,
  WorkspaceFileError,
  dockActions,
  useCustomWorkspaces,
  useDockLayout,
  workspaceActions,
  type BuiltinWorkspaceId,
} from './workspace/dockStore';
import { WorkspaceModeCards } from './workspace/WorkspaceModeSwitcher';
import { useWorkspaceModeState, workspaceModeActions } from './workspace/workspaceModeStore';

const BUILTIN_ICONS: Record<BuiltinWorkspaceId, ReactNode> = {
  illustration: <Palette className="h-4 w-4" aria-hidden />,
  comic: <PanelsTopLeft className="h-4 w-4" aria-hidden />,
  animation: <Clapperboard className="h-4 w-4" aria-hidden />,
  collab: <MessagesSquare className="h-4 w-4" aria-hidden />,
};

type Status = { tone: 'ok' | 'error'; text: string } | null;

function downloadText(fileName: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function WorkspacePresetsMenu({ onClose }: { onClose: () => void }) {
  const { t, language } = useI18n();
  const labels = t.workspacePresets;
  const layout = useDockLayout();
  const customs = useCustomWorkspaces();
  const modeState = useWorkspaceModeState();
  const [name, setName] = useState('');
  const [status, setStatus] = useState<Status>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const active = layout.workspaceId;
  const fill = (text: string, values: Record<string, string>) =>
    Object.entries(values).reduce((out, [key, value]) => out.replace(`{${key}}`, value), text);
  const nameOf = (id: string) => (BUILTIN_WORKSPACE_IDS as readonly string[]).includes(id)
    ? labels.presets[id as BuiltinWorkspaceId].name
    : customs.find((preset) => preset.id === id)?.name ?? id;

  const apply = (id: string) => {
    if (workspaceActions.apply(id)) setStatus({ tone: 'ok', text: fill(labels.applied, { name: nameOf(id) }) });
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    const chosen = name.trim() || fill(labels.defaultName, { n: String(customs.length + 1) });
    const preset = workspaceActions.saveCurrent(chosen);
    if (!preset) {
      setStatus({ tone: 'error', text: chosen ? labels.errors.full : labels.errors.nameRequired });
      return;
    }
    setName('');
    setStatus({ tone: 'ok', text: fill(labels.saved, { name: preset.name }) });
  };
  const exportFile = (id: string | null) => {
    const file = workspaceActions.exportFile(id, id ? nameOf(id) : (active ? nameOf(active) : labels.title));
    if (!file) return;
    downloadText(file.fileName, file.text);
    setStatus({ tone: 'ok', text: fill(labels.exported, { file: file.fileName }) });
  };
  const importFile = async (file: File | undefined) => {
    if (!file) return;
    let text: string;
    try {
      text = await file.text();
    } catch {
      setStatus({ tone: 'error', text: labels.errors.readFailed });
      return;
    }
    try {
      const fallback = file.name.replace(/\.lumina-workspace\.json$|\.json$/i, '');
      const preset = workspaceActions.importFile(text, fallback);
      setStatus({ tone: 'ok', text: fill(labels.imported, { name: preset.name }) });
    } catch (error) {
      const code = error instanceof WorkspaceFileError ? error.code : 'invalidLayout';
      setStatus({ tone: 'error', text: labels.errors[code] });
    }
  };
  const remove = (id: string) => {
    if (confirmRemoveId !== id) {
      setConfirmRemoveId(id);
      window.setTimeout(() => setConfirmRemoveId((current) => (current === id ? null : current)), 3000);
      return;
    }
    setConfirmRemoveId(null);
    workspaceActions.remove(id);
  };
  const dateOf = (ms: number) => {
    try {
      return new Date(ms).toLocaleDateString(language, { month: 'short', day: 'numeric' });
    } catch {
      return '';
    }
  };

  return (
    <AtelierModal title={labels.title} subtitle={labels.subtitle} icon={<LayoutDashboard />} onClose={onClose} width="lg"
      footer={(
        <>
          <input ref={fileRef} type="file" hidden data-testid="workspace-import-input" accept={pickable(`${WORKSPACE_FILE_EXTENSION},.json,application/json`)}
            onChange={(event) => { void importFile(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />
          <button type="button" data-testid="workspace-import" onClick={() => fileRef.current?.click()} className={modalButton.secondary}>
            <span className="inline-flex items-center gap-1.5"><Upload className="h-3.5 w-3.5" aria-hidden />{labels.import}</span>
          </button>
          <button type="button" data-testid="workspace-export-current" onClick={() => exportFile(null)} className={modalButton.secondary}>
            <span className="inline-flex items-center gap-1.5"><Download className="h-3.5 w-3.5" aria-hidden />{labels.exportCurrent}</span>
          </button>
          <button type="button" data-testid="workspace-restore-default" className={modalButton.secondary}
            onClick={() => { dockActions.reset(); setStatus({ tone: 'ok', text: labels.restoreDefault }); }}>
            <span className="inline-flex items-center gap-1.5"><RotateCcw className="h-3.5 w-3.5" aria-hidden />{labels.restoreDefault}</span>
          </button>
          <button type="button" onClick={onClose} className={modalButton.primary}>{t.common.close}</button>
        </>
      )}>
      <div className="atelier-workspace-presets space-y-4" data-testid="workspace-presets">
        <section className="space-y-2 rounded-xl border border-neutral-800 bg-neutral-900/50 p-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-[11px] font-semibold uppercase tracking-wide text-neutral-300">{t.workspaceModes.title}</h3>
              <p className="text-[11px] text-neutral-400">{t.workspaceModes.subtitle}</p>
            </div>
            <label className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-neutral-700/80 bg-neutral-950/70 px-2.5 py-1 text-[11px] text-neutral-200">
              <input
                type="checkbox"
                checked={modeState.edgeToEdgeCanvas}
                onChange={(e) => workspaceModeActions.setEdgeToEdgeCanvas(e.target.checked)}
                className="accent-indigo-500"
              />
              <span>{t.workspaceModes.edgeToEdge}</span>
            </label>
          </div>
          <WorkspaceModeCards />
        </section>
        <section className="space-y-1.5">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400">{labels.builtinTitle}</h3>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {BUILTIN_WORKSPACE_IDS.map((id) => {
              const on = active === id;
              return (
                <button key={id} type="button" data-testid={`workspace-builtin-${id}`} aria-pressed={on} onClick={() => apply(id)}
                  className={`atelier-preset-card relative flex min-w-0 items-start gap-2 overflow-hidden rounded-lg border p-2 text-left transition ${
                    on ? 'border-indigo-400/70 bg-indigo-500/15' : 'border-neutral-800 bg-neutral-900/60 hover:border-neutral-600'
                  }`}>
                  <span className={`mt-0.5 shrink-0 ${on ? 'text-indigo-300' : 'text-neutral-400'}`}>{BUILTIN_ICONS[id]}</span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1 text-xs font-semibold text-neutral-100">
                      <span className="truncate">{labels.presets[id].name}</span>
                      {on && <Check className="h-3 w-3 shrink-0 text-indigo-300" aria-label={labels.active} />}
                    </span>
                    <span className="mt-0.5 block text-[11px] leading-snug text-neutral-400">{labels.presets[id].desc}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="space-y-1.5">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400">{labels.customTitle}</h3>
          {customs.length === 0 ? (
            <p data-testid="workspace-custom-empty" className="rounded-lg border border-dashed border-neutral-800 px-3 py-2 text-[11px] text-neutral-500">{labels.emptyCustom}</p>
          ) : (
            <ul className="space-y-1" data-testid="workspace-custom-list">
              {customs.map((preset) => {
                const on = active === preset.id;
                const confirming = confirmRemoveId === preset.id;
                return (
                  <li key={preset.id} className={`atelier-preset-card relative flex min-w-0 items-center gap-1 overflow-hidden rounded-lg border pr-1 ${
                    on ? 'border-indigo-400/70 bg-indigo-500/15' : 'border-neutral-800 bg-neutral-900/60'
                  }`} data-active={on ? 'true' : 'false'} data-testid="workspace-custom-item" data-workspace-name={preset.name}>
                    <button type="button" data-testid="workspace-custom-apply" onClick={() => apply(preset.id)}
                      className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left">
                      <span className="min-w-0 flex-1 truncate text-xs text-neutral-100">{preset.name}</span>
                      {on && <Check className="h-3 w-3 shrink-0 text-indigo-300" aria-label={labels.active} />}
                      <span className="shrink-0 text-[10px] tabular-nums text-neutral-500">{dateOf(preset.createdAt)}</span>
                    </button>
                    <button type="button" data-testid="workspace-custom-export" onClick={() => exportFile(preset.id)}
                      title={fill(labels.exportPreset, { name: preset.name })} aria-label={fill(labels.exportPreset, { name: preset.name })}
                      className="atelier-icon-btn h-6 w-6 shrink-0"><Download className="h-3.5 w-3.5" /></button>
                    <button type="button" data-testid="workspace-custom-remove" onClick={() => remove(preset.id)}
                      title={confirming ? labels.confirmRemove : labels.remove} aria-label={confirming ? labels.confirmRemove : labels.remove}
                      className={`h-6 shrink-0 rounded-md px-1.5 text-[10px] transition ${confirming ? 'bg-rose-600 text-white' : 'atelier-icon-btn w-6 hover:!text-rose-400'}`}>
                      {confirming ? labels.confirmRemove : <Trash2 className="h-3.5 w-3.5" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <form onSubmit={save} className="flex min-w-0 flex-wrap items-center gap-1.5 pt-1">
            <input type="text" data-testid="workspace-save-name" value={name} maxLength={WORKSPACE_NAME_MAX}
              onChange={(event) => setName(event.target.value)} placeholder={labels.namePlaceholder} aria-label={labels.namePlaceholder}
              className="atelier-field h-7 min-w-0 flex-1 basis-40 px-2 text-xs" />
            <button type="submit" data-testid="workspace-save" className={`${modalButton.primary} !py-1.5`}>
              <Save className="h-3.5 w-3.5" aria-hidden />{labels.saveCurrent}
            </button>
          </form>
        </section>

        {status && (
          <p role="status" data-testid="workspace-status" data-tone={status.tone}
            className={`rounded-md px-2 py-1 text-[11px] ${status.tone === 'error' ? 'bg-rose-950/50 text-rose-200' : 'bg-emerald-950/40 text-emerald-200'}`}>
            {status.text}
          </p>
        )}
      </div>
    </AtelierModal>
  );
}
