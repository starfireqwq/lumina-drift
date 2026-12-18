import React, { useState, useSyncExternalStore } from 'react';
import { ChevronLeft, ChevronRight, Check, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import {
  WORKFLOW_MAX_GROUPS,
  WORKFLOW_MAX_PRESETS,
  WORKFLOW_NAME_MAX,
  activeWorkflowGroup,
  addWorkflowGroup,
  applyWorkflowPreset,
  captureWorkflowPreset,
  getWorkflowHost,
  getWorkflowState,
  moveWorkflowPreset,
  removeWorkflowGroup,
  removeWorkflowPreset,
  renameWorkflowGroup,
  selectWorkflowGroup,
  setWorkflowState,
  subscribeWorkflowHost,
  subscribeWorkflowState,
  updateWorkflowPreset,
} from '../../engine/workflowPresets';

/**
 * 工作流按鈕: saved "tool + brush + colour" combos in tabs. Shown in the quick keys panel and,
 * compact, on the popup palette's brush page.
 */
export const WorkflowButtons: React.FC<{ compact?: boolean; onApplied?: () => void }> = ({ compact = false, onApplied }) => {
  const { t } = useI18n();
  const q = t.quickActions;
  const state = useSyncExternalStore(subscribeWorkflowState, getWorkflowState, getWorkflowState);
  const hasHost = useSyncExternalStore(subscribeWorkflowHost, () => Boolean(getWorkflowHost()), () => false);
  const [editing, setEditing] = useState(false);
  const group = activeWorkflowGroup(state);
  const tabClass = (on: boolean) => `shrink-0 rounded-md px-2 py-0.5 text-[11px] ${on ? 'bg-indigo-600 text-white' : 'text-neutral-400 hover:bg-neutral-800 hover:text-white'}`;

  if (compact) {
    return (
      <div className="flex flex-col items-center gap-1" data-testid="workflow-buttons-compact">
        {state.groups.length > 1 && (
          <div className="flex max-w-[150px] gap-0.5 overflow-x-auto" role="tablist" aria-label={q.workflowTitle}>
            {state.groups.map((g) => (
              <button key={g.id} type="button" role="tab" aria-selected={g.id === group.id} className={tabClass(g.id === group.id)}
                onClick={() => setWorkflowState(selectWorkflowGroup(getWorkflowState(), g.id))}>{g.name}</button>
            ))}
          </div>
        )}
        <div className="flex max-w-[156px] flex-wrap justify-center gap-1">
          {group.presets.slice(0, 8).map((p) => (
            <button key={p.id} type="button" title={p.name} aria-label={p.name} data-testid="workflow-button"
              className="h-6 w-6 rounded-full border border-white/40 hover:ring-2 hover:ring-white"
              style={{ backgroundColor: p.color ?? '#30313B' }}
              onClick={() => { applyWorkflowPreset(p); onApplied?.(); }} />
          ))}
          <button type="button" disabled={!hasHost || group.presets.length >= WORKFLOW_MAX_PRESETS} title={q.workflowSaveHint} aria-label={q.workflowSave}
            data-testid="workflow-save-compact"
            className="grid h-6 w-6 place-items-center rounded-full border border-dashed border-neutral-500 text-neutral-300 hover:text-white disabled:opacity-40"
            onClick={() => captureWorkflowPreset()}>
            <Plus className="h-3 w-3" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <section className="flex flex-col gap-1.5" data-testid="workflow-buttons" aria-label={q.workflowTitle}>
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-bold text-neutral-500" title={q.workflowHint}>{q.workflowTitle}</span>
        <button type="button" aria-pressed={editing} aria-label={q.workflowEdit} title={q.workflowEdit} data-testid="workflow-edit"
          className="grid h-5 w-5 place-items-center rounded text-neutral-500 hover:bg-neutral-800 hover:text-white"
          onClick={() => setEditing(!editing)}>
          {editing ? <Check className="h-3 w-3" /> : <Pencil className="h-3 w-3" />}
        </button>
      </div>
      <div className="flex items-center gap-0.5 overflow-x-auto" role="tablist" aria-label={q.workflowTitle}>
        {state.groups.map((g) => (
          <button key={g.id} type="button" role="tab" aria-selected={g.id === group.id} className={tabClass(g.id === group.id)} data-testid="workflow-tab"
            onClick={() => setWorkflowState(selectWorkflowGroup(getWorkflowState(), g.id))}>{g.name}</button>
        ))}
        {editing && state.groups.length < WORKFLOW_MAX_GROUPS && (
          <button type="button" aria-label={q.workflowAddGroup} title={q.workflowAddGroup} data-testid="workflow-add-group"
            className="grid h-5 w-5 shrink-0 place-items-center rounded text-neutral-400 hover:bg-neutral-800 hover:text-white"
            onClick={() => setWorkflowState(addWorkflowGroup(getWorkflowState(), String(getWorkflowState().groups.length + 1)))}>
            <Plus className="h-3 w-3" />
          </button>
        )}
      </div>
      {editing && (
        <div className="flex items-center gap-1">
          <input value={group.name} maxLength={WORKFLOW_NAME_MAX} aria-label={q.workflowGroupName} data-testid="workflow-group-name"
            className="min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-900 px-1.5 py-0.5 text-[11px] text-white"
            onChange={(e) => setWorkflowState(renameWorkflowGroup(getWorkflowState(), group.id, e.target.value || ' '))} />
          <button type="button" disabled={state.groups.length <= 1} aria-label={q.workflowRemoveGroup} title={q.workflowRemoveGroup}
            className="grid h-6 w-6 place-items-center rounded text-neutral-400 hover:bg-red-900/50 hover:text-white disabled:opacity-30"
            onClick={() => setWorkflowState(removeWorkflowGroup(getWorkflowState(), group.id))}>
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      )}
      {group.presets.length === 0 && !editing && <p className="text-[11px] leading-snug text-neutral-500">{q.workflowEmpty}</p>}
      {editing ? (
        <div className="flex flex-col gap-1">
          {group.presets.map((p, i) => (
            <div key={p.id} className="flex items-center gap-1" data-testid="workflow-edit-row">
              <span className="h-4 w-4 shrink-0 rounded-sm border border-white/40" style={{ backgroundColor: p.color ?? 'transparent' }} />
              <input value={p.name} maxLength={WORKFLOW_NAME_MAX} aria-label={q.workflowButtonName}
                className="min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-900 px-1.5 py-0.5 text-[11px] text-white"
                onChange={(e) => setWorkflowState(updateWorkflowPreset(getWorkflowState(), p.id, { name: e.target.value || ' ' }))} />
              <button type="button" disabled={i === 0} aria-label={q.workflowMoveLeft} title={q.workflowMoveLeft}
                className="grid h-5 w-5 place-items-center rounded text-neutral-400 hover:text-white disabled:opacity-30"
                onClick={() => setWorkflowState(moveWorkflowPreset(getWorkflowState(), p.id, -1))}><ChevronLeft className="h-3 w-3" /></button>
              <button type="button" disabled={i === group.presets.length - 1} aria-label={q.workflowMoveRight} title={q.workflowMoveRight}
                className="grid h-5 w-5 place-items-center rounded text-neutral-400 hover:text-white disabled:opacity-30"
                onClick={() => setWorkflowState(moveWorkflowPreset(getWorkflowState(), p.id, 1))}><ChevronRight className="h-3 w-3" /></button>
              <button type="button" disabled={!hasHost} aria-label={q.workflowUpdate} title={q.workflowUpdate}
                className="grid h-5 w-5 place-items-center rounded text-neutral-400 hover:text-white disabled:opacity-30"
                onClick={() => {
                  const snap = getWorkflowHost()?.capture();
                  if (snap) setWorkflowState(updateWorkflowPreset(getWorkflowState(), p.id, { ...snap, name: p.name }));
                }}><RefreshCw className="h-3 w-3" /></button>
              <button type="button" aria-label={q.workflowRemove} title={q.workflowRemove} data-testid="workflow-remove"
                className="grid h-5 w-5 place-items-center rounded text-neutral-400 hover:bg-red-900/50 hover:text-white"
                onClick={() => setWorkflowState(removeWorkflowPreset(getWorkflowState(), p.id))}><X className="h-3 w-3" /></button>
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-1">
          {group.presets.map((p) => (
            <button key={p.id} type="button" title={p.name} data-testid="workflow-button"
              className="flex min-h-9 items-center gap-1.5 rounded-lg border border-neutral-700 bg-neutral-800/70 px-1.5 text-left text-[11px] text-neutral-100 hover:bg-neutral-700 active:bg-indigo-600"
              onClick={() => { applyWorkflowPreset(p); onApplied?.(); }}>
              <span className="h-4 w-4 shrink-0 rounded-full border border-white/40" style={{ backgroundColor: p.color ?? 'transparent' }} />
              <span className="truncate">{p.name}</span>
            </button>
          ))}
        </div>
      )}
      <button type="button" disabled={!hasHost || group.presets.length >= WORKFLOW_MAX_PRESETS} title={q.workflowSaveHint} data-testid="workflow-save"
        className="flex items-center justify-center gap-1 rounded-lg border border-dashed border-neutral-700 py-1 text-[11px] text-neutral-400 hover:text-white disabled:opacity-40"
        onClick={() => captureWorkflowPreset()}>
        <Plus className="h-3 w-3" />{q.workflowSave}
      </button>
    </section>
  );
};
