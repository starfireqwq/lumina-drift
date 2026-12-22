import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  GripHorizontal,
  GripVertical,
  Maximize2,
  Monitor,
  Plus,
  RotateCcw,
  Save,
  Search,
  Settings,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Tablet,
  Trash2,
  X,
} from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import {
  BUILTIN_DESKTOP_MINIMAL_PRESETS,
  DESKTOP_MINIMAL_MODULE_KEYS,
  QUICK_CAPSULE_ACTION_IDS,
  useWorkspaceModeState,
  workspaceModeActions,
  type QuickCapsuleActionId,
  type QuickCapsuleDockEdge,
  type WorkspaceInterfaceMode,
} from './workspaceModeStore';

const MODE_ORDER: ReadonlyArray<{
  id: WorkspaceInterfaceMode;
  i18nKey: 'professional' | 'tabletMinimal' | 'pocket' | 'desktopMinimal';
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'professional', i18nKey: 'professional', icon: Monitor },
  { id: 'tablet-minimal', i18nKey: 'tabletMinimal', icon: Tablet },
  { id: 'pocket', i18nKey: 'pocket', icon: Smartphone },
  { id: 'desktop-minimal', i18nKey: 'desktopMinimal', icon: SlidersHorizontal },
];

const DOCK_EDGES: readonly QuickCapsuleDockEdge[] = ['top', 'bottom', 'left', 'right', 'float'];

export interface WorkspaceModeSwitcherProps {
  isPhone?: boolean;
  onAfterSelect?: () => void;
}

export const WorkspaceModeCards: React.FC<WorkspaceModeSwitcherProps> = ({ isPhone = false, onAfterSelect }) => {
  const { t } = useI18n();
  const wm = t.workspaceModes;
  const state = useWorkspaceModeState();
  const visibleModes = isPhone ? MODE_ORDER.filter((m) => m.id !== 'desktop-minimal') : MODE_ORDER;

  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="workspace-mode-cards">
      {visibleModes.map(({ id, i18nKey, icon: Icon }) => {
        const active = state.mode === id;
        const copy = wm.modes[i18nKey];
        return (
          <button
            key={id}
            type="button"
            data-testid={`workspace-mode-card-${id}`}
            aria-pressed={active}
            onClick={() => {
              workspaceModeActions.setMode(id);
              onAfterSelect?.();
            }}
            className={`relative flex items-start gap-2.5 rounded-xl border p-2.5 text-left transition ${
              active
                ? 'border-indigo-400/80 bg-indigo-500/20 text-neutral-100 shadow-sm'
                : 'border-neutral-700/70 bg-neutral-900/60 text-neutral-200 hover:border-neutral-500 hover:bg-neutral-800/70'
            }`}
          >
            <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${active ? 'bg-indigo-500/30 text-indigo-200' : 'bg-white/5 text-neutral-400'}`}>
              <Icon className="h-4 w-4" aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 text-xs font-semibold">
                <span className="truncate">{copy.name}</span>
                {active && <Check className="h-3.5 w-3.5 shrink-0 text-indigo-300" aria-hidden />}
              </span>
              <span className="mt-0.5 block text-[11px] leading-snug text-neutral-400">{copy.desc}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
};

export interface DesktopMinimalCustomizerProps {
  target: 'desktop' | 'tablet';
  isPhone?: boolean;
  onOpenSettings?: () => void;
  onClose: () => void;
}

export const DesktopMinimalCustomizer: React.FC<DesktopMinimalCustomizerProps> = ({ target, isPhone = false, onOpenSettings, onClose }) => {
  const { t } = useI18n();
  const wm = t.workspaceModes;
  const state = useWorkspaceModeState();
  const [search, setSearch] = useState('');
  const [presetName, setPresetName] = useState('');
  const isDesktopTarget = target === 'desktop';
  const activeItems = isDesktopTarget ? state.desktopMinimal.capsule.items : state.tabletCapsuleItems;

  const filteredAvailable = useMemo(() => {
    const q = search.trim().toLowerCase();
    return QUICK_CAPSULE_ACTION_IDS.filter((id) => {
      if (!q) return true;
      const label = wm.actions[id].toLowerCase();
      return label.includes(q) || id.toLowerCase().includes(q);
    });
  }, [search, wm.actions]);

  const handleSavePreset = (e: React.FormEvent) => {
    e.preventDefault();
    const name = presetName.trim();
    if (!name) return;
    const saved = workspaceModeActions.saveDesktopMinimalPreset(name);
    if (saved) setPresetName('');
  };

  return (
    <div
      data-testid="desktop-minimal-customizer"
      role="dialog"
      aria-label={wm.desktopCustomTitle}
      onPointerDown={(e) => e.stopPropagation()}
      className="atelier-popover fixed right-3 top-14 z-[88] flex max-h-[calc(100dvh-76px)] w-[min(390px,calc(100vw-24px))] flex-col overflow-hidden rounded-2xl border text-neutral-100 shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-neutral-700/70 px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-indigo-300" aria-hidden />
          <span className="text-xs font-semibold">{wm.desktopCustomTitle}</span>
        </div>
        {onOpenSettings && (
          <button
            type="button"
            data-testid="customizer-open-settings"
            onClick={() => { onOpenSettings(); onClose(); }}
            className="ml-auto mr-1 flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] text-neutral-200 hover:bg-white/10"
          >
            <Settings className="h-3.5 w-3.5" aria-hidden />
            {t.navbar.settings}
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label={t.common.close}
          className="atelier-icon-btn h-7 w-7 rounded-lg text-neutral-400 hover:bg-white/10 hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3.5 text-xs">
        <section className="space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400">{wm.title}</div>
          <WorkspaceModeCards isPhone={isPhone} />
        </section>

        <section className="space-y-2.5 rounded-xl border border-neutral-700/70 bg-neutral-900/40 p-2.5">
          <label className="flex cursor-pointer items-start justify-between gap-3">
            <span className="flex flex-col gap-0.5">
              <span className="flex items-center gap-1.5 font-medium text-neutral-100">
                <Maximize2 className="h-3.5 w-3.5 text-indigo-300" aria-hidden />
                {wm.edgeToEdge}
              </span>
              <span className="text-[11px] text-neutral-400">{wm.edgeToEdgeDesc}</span>
            </span>
            <input
              type="checkbox"
              data-testid="workspace-edge-to-edge-toggle"
              checked={state.edgeToEdgeCanvas}
              onChange={(e) => workspaceModeActions.setEdgeToEdgeCanvas(e.target.checked)}
              className="mt-1 shrink-0 accent-indigo-500"
            />
          </label>
          <label className="flex cursor-pointer items-start justify-between gap-3 border-t border-white/10 pt-2">
            <span className="flex flex-col gap-0.5">
              <span className="flex items-center gap-1.5 font-medium text-neutral-100">
                <Sparkles className="h-3.5 w-3.5 text-sky-300" aria-hidden />
                {wm.springMotion}
              </span>
              <span className="text-[11px] text-neutral-400">{wm.springMotionDesc}</span>
            </span>
            <input
              type="checkbox"
              data-testid="workspace-spring-motion-toggle"
              checked={state.springMotion}
              onChange={(e) => workspaceModeActions.setSpringMotion(e.target.checked)}
              className="mt-1 shrink-0 accent-indigo-500"
            />
          </label>
        </section>

        {isDesktopTarget && (
          <section className="space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400">{wm.modulesTitle}</div>
            <div className="grid grid-cols-2 gap-1.5">
              {DESKTOP_MINIMAL_MODULE_KEYS.map((key) => {
                const checked = state.desktopMinimal.modules[key];
                return (
                  <label
                    key={key}
                    className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 transition ${
                      checked ? 'border-indigo-400/70 bg-indigo-500/20 text-neutral-100' : 'border-neutral-700/70 bg-neutral-900/40 text-neutral-300 hover:bg-neutral-800/60'
                    }`}
                  >
                    <span className="truncate text-[11px]">{wm.modules[key]}</span>
                    <input
                      type="checkbox"
                      data-testid={`desktop-minimal-module-${key}`}
                      checked={checked}
                      onChange={(e) => workspaceModeActions.setDesktopMinimalModule(key, e.target.checked)}
                      className="shrink-0 accent-indigo-500"
                    />
                  </label>
                );
              })}
            </div>
          </section>
        )}

        <section className="space-y-2">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400">{wm.capsuleTitle}</div>

          {isDesktopTarget && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-white/[0.02] p-2">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="capsule-orient-horizontal"
                  aria-pressed={state.desktopMinimal.capsule.orientation === 'horizontal'}
                  onClick={() => workspaceModeActions.setDesktopCapsule({ orientation: 'horizontal' })}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] ${
                    state.desktopMinimal.capsule.orientation === 'horizontal' ? 'bg-indigo-500/30 text-white ring-1 ring-indigo-400/60' : 'text-neutral-400 hover:bg-white/10'
                  }`}
                >
                  <GripHorizontal className="h-3.5 w-3.5" aria-hidden />
                  {wm.capsuleHorizontal}
                </button>
                <button
                  type="button"
                  data-testid="capsule-orient-vertical"
                  aria-pressed={state.desktopMinimal.capsule.orientation === 'vertical'}
                  onClick={() => workspaceModeActions.setDesktopCapsule({ orientation: 'vertical' })}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] ${
                    state.desktopMinimal.capsule.orientation === 'vertical' ? 'bg-indigo-500/30 text-white ring-1 ring-indigo-400/60' : 'text-neutral-400 hover:bg-white/10'
                  }`}
                >
                  <GripVertical className="h-3.5 w-3.5" aria-hidden />
                  {wm.capsuleVertical}
                </button>
              </div>
              <div className="ml-auto flex flex-wrap items-center gap-1">
                {DOCK_EDGES.map((edge) => (
                  <button
                    key={edge}
                    type="button"
                    data-testid={`capsule-edge-${edge}`}
                    aria-pressed={state.desktopMinimal.capsule.dockEdge === edge}
                    onClick={() => workspaceModeActions.setDesktopCapsule({ dockEdge: edge, pos: edge === 'float' ? state.desktopMinimal.capsule.pos : null })}
                    className={`rounded-md px-1.5 py-0.5 text-[10px] ${
                      state.desktopMinimal.capsule.dockEdge === edge ? 'bg-indigo-500/35 text-white' : 'text-neutral-400 hover:bg-white/10'
                    }`}
                  >
                    {wm.capsuleEdges[edge]}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Active ordered items with up/down/remove */}
          <div className="flex flex-wrap gap-1" data-testid="capsule-active-items">
            {activeItems.map((id, idx) => (
              <div
                key={id}
                className="inline-flex items-center gap-0.5 rounded-full border border-indigo-400/40 bg-indigo-500/15 pl-2 pr-1 py-0.5 text-[11px] text-indigo-100"
              >
                <span>{wm.actions[id]}</span>
                <button
                  type="button"
                  disabled={idx === 0}
                  onClick={() => workspaceModeActions.moveCapsuleItem(target, id, -1)}
                  aria-label="move up"
                  className="rounded p-0.5 text-indigo-200/80 hover:bg-white/10 disabled:opacity-30"
                >
                  <ArrowUp className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  disabled={idx === activeItems.length - 1}
                  onClick={() => workspaceModeActions.moveCapsuleItem(target, id, 1)}
                  aria-label="move down"
                  className="rounded p-0.5 text-indigo-200/80 hover:bg-white/10 disabled:opacity-30"
                >
                  <ArrowDown className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  disabled={activeItems.length <= 1}
                  onClick={() => workspaceModeActions.removeCapsuleItem(target, id)}
                  aria-label={t.common.delete}
                  className="rounded p-0.5 text-rose-300 hover:bg-rose-500/20 disabled:opacity-30"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>

          {/* Search and add actions */}
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-neutral-400" aria-hidden />
            <input
              type="search"
              data-testid="capsule-action-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={wm.capsuleSearchPlaceholder}
              className="w-full rounded-lg border border-white/10 bg-neutral-900/90 py-1.5 pl-8 pr-2.5 text-xs text-white placeholder-neutral-500 focus:border-indigo-400 focus:outline-none"
            />
          </div>
          <div className="flex max-h-28 flex-wrap gap-1 overflow-y-auto rounded-lg border border-white/5 bg-black/20 p-1.5">
            {filteredAvailable.map((id: QuickCapsuleActionId) => {
              const included = activeItems.includes(id);
              return (
                <button
                  key={id}
                  type="button"
                  data-testid={`capsule-pool-${id}`}
                  aria-pressed={included}
                  onClick={() => {
                    if (included) workspaceModeActions.removeCapsuleItem(target, id);
                    else workspaceModeActions.addCapsuleItem(target, id);
                  }}
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] transition ${
                    included
                      ? 'bg-indigo-500/30 text-indigo-100 ring-1 ring-indigo-400/60'
                      : 'bg-white/5 text-neutral-300 hover:bg-white/10'
                  }`}
                >
                  {included ? <Check className="h-3 w-3" aria-hidden /> : <Plus className="h-3 w-3" aria-hidden />}
                  <span>{wm.actions[id]}</span>
                </button>
              );
            })}
          </div>
        </section>

        {isDesktopTarget && (
          <section className="space-y-2 border-t border-white/10 pt-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400">{wm.presetsTitle}</span>
              <button
                type="button"
                data-testid="desktop-minimal-reset"
                onClick={() => workspaceModeActions.resetDesktopMinimal()}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-neutral-400 hover:bg-white/10 hover:text-white"
              >
                <RotateCcw className="h-3 w-3" aria-hidden />
                {wm.presetReset}
              </button>
            </div>

            <div className="grid grid-cols-1 gap-1.5">
              {BUILTIN_DESKTOP_MINIMAL_PRESETS.map((preset) => {
                const active = state.desktopMinimal.activePresetId === preset.id;
                const label = wm.builtinPresets[preset.id as keyof typeof wm.builtinPresets] ?? preset.name;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`desktop-minimal-preset-${preset.id}`}
                    aria-pressed={active}
                    onClick={() => workspaceModeActions.applyDesktopMinimalPreset(preset.id)}
                    className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-left text-[11px] transition ${
                      active ? 'border-indigo-400/70 bg-indigo-500/20 text-white' : 'border-white/10 bg-white/[0.02] text-neutral-200 hover:bg-white/5'
                    }`}
                  >
                    <span className="font-medium">{label}</span>
                    {active && <Check className="h-3.5 w-3.5 text-indigo-300" aria-hidden />}
                  </button>
                );
              })}

              {state.desktopMinimal.customPresets.map((preset) => {
                const active = state.desktopMinimal.activePresetId === preset.id;
                return (
                  <div
                    key={preset.id}
                    className={`flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] ${
                      active ? 'border-indigo-400/70 bg-indigo-500/20 text-white' : 'border-white/10 bg-white/[0.02] text-neutral-200'
                    }`}
                  >
                    <button
                      type="button"
                      data-testid={`desktop-minimal-custom-preset-${preset.id}`}
                      onClick={() => workspaceModeActions.applyDesktopMinimalPreset(preset.id)}
                      className="min-w-0 flex-1 truncate text-left font-medium hover:underline"
                    >
                      {preset.name}
                    </button>
                    <button
                      type="button"
                      onClick={() => workspaceModeActions.deleteDesktopMinimalPreset(preset.id)}
                      aria-label={wm.presetDelete}
                      className="rounded p-1 text-neutral-400 hover:bg-rose-500/20 hover:text-rose-300"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>

            <form onSubmit={handleSavePreset} className="flex items-center gap-1.5">
              <input
                type="text"
                data-testid="desktop-minimal-preset-name"
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                maxLength={36}
                placeholder={wm.presetNamePlaceholder}
                className="min-w-0 flex-1 rounded-lg border border-white/10 bg-neutral-900/90 px-2.5 py-1.5 text-xs text-white placeholder-neutral-500 focus:border-indigo-400 focus:outline-none"
              />
              <button
                type="submit"
                data-testid="desktop-minimal-preset-save"
                disabled={!presetName.trim()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
              >
                <Save className="h-3.5 w-3.5" aria-hidden />
                {wm.presetSave}
              </button>
            </form>
          </section>
        )}
      </div>
    </div>
  );
};
