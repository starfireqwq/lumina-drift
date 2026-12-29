import { QUICK_SHAPE_KINDS } from '../engine/quickShape';
import { ColorDropSettingsSection } from './workspace/ColorDropSettingsSection';
import { WebAppSettings } from './WebAppNotes';
import { isFixedWebApp } from '../utils/webApp';
import { ColorWheelSettingsSection } from './workspace/ColorWheelSettingsSection';
import { GamepadSettingsSection } from './gamepad/GamepadSettingsSection';
import { TabletExpressKeysSection } from './tablet/TabletExpressKeysSection';
import { TouchToolStripSection } from './workspace/TouchToolStripSection';
import { SimulatedPressureSettingsSection } from './workspace/SimulatedPressureSettingsSection';
import React, { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Activity,
  AlertCircle,
  Check,
  Cloud,
  Cpu,
  Crosshair,
  Download,
  ExternalLink,
  FolderOpen,
  Globe,
  Hand,
  HardDrive,
  History,
  LayoutPanelLeft,
  Keyboard,
  Minus,
  Moon,
  Palette,
  PenTool,
  Plus,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Search,
  GraduationCap,
  Server,
  Sliders,
  Sparkles,
  Sun,
  X,
  ZoomIn,
} from 'lucide-react';
import { NumericDraftInput } from './NumericDraftInput';
import {
  setUiScale, UI_SCALE_MAX, UI_SCALE_MIN, useUiScale,
  setUiFontScale, UI_FONT_SCALE_DEFAULT, UI_FONT_SCALE_MAX, UI_FONT_SCALE_MIN, useUiFontScale,
} from '../theme/uiScale';
import { isReducedMotion, setMotionMode, useMotionMode, type MotionMode } from '../theme/motion';
import { resolveSystemLanguage, SUPPORTED_LANGUAGES } from '../locales';
import { useI18n, Language } from '../context/I18nContext';
import { ShortcutItem, ShortcutManager, ANIMATION_SHORTCUT_PRESET } from '../engine/ShortcutManager';
import { localizeShortcut } from '../utils/shortcutLabels';
import { ThemePicker } from './ThemePicker';
import { evaluatePressureCurve, type PressureCurveConfig } from '@atelier/shared';
import {
  DEFAULT_PRESSURE_CURVE,
  readGlobalPressureSmoothing,
  readStylusPressureCurve,
  saveGlobalPressureSmoothing,
  saveStylusPressureCurve,
} from '../engine/stylusPressure';
import {
  checkForAppUpdate,
  getAutoUpdateCheckEnabled,
  getCurrentAppVersion,
  setAutoUpdateCheckEnabled,
  setSkippedUpdateVersion,
  type UpdateCheckResult,
} from '../services/updateChecker';
import {
  applySimulatedReleaseTaper,
  getDesktopPopupPaletteEnabled,
  getDesktopPopupPaletteTrigger,
  getPressureTouchAsStylus,
  getQuickShapeDelayMs,
  getQuickShapeEnabled,
  getShowBrushCrosshair,
  setDesktopPopupPaletteEnabled,
  setDesktopPopupPaletteTrigger,
  setPressureTouchAsStylus,
  setQuickShapeDelayMs,
  setQuickShapeEnabled,
  setShowBrushCrosshair,
  subscribeDesktopPopupPaletteEnabled,
  getSpringToolKeysEnabled,
  setSpringToolKeysEnabled,
  subscribeSpringToolKeysEnabled,
  subscribeDesktopPopupPaletteTrigger,
  subscribePressureTouchAsStylus,
  subscribeQuickShapeDelayMs,
  getQuickShapeOptions,
  setQuickShapeOptions,
  subscribeQuickShapeOptions,
  subscribeQuickShapeEnabled,
  subscribeShowBrushCrosshair,
  getCanvasCursorStyle,
  setCanvasCursorStyle,
  CANVAS_CURSOR_STYLES,
  QUICK_SHAPE_MAX_DELAY_MS,
  QUICK_SHAPE_MIN_DELAY_MS,
  type DesktopPopupPaletteTrigger,
} from '../engine/inputPreferences';
import {
  getTouchGestureSettings,
  MAX_LONG_PRESS_DELAY_MS,
  MIN_LONG_PRESS_DELAY_MS,
  resetTouchGestureSettings,
  subscribeTouchGestureSettings,
  updateTouchGestureSettings,
  type PalmRejectionMode,
  type TouchLongPressAction,
  type TouchTapAction,
  TOUCH_TAP_ACTIONS,
  TOUCH_TAP_FINGERS,
  type TouchSingleFingerMode,
} from '../engine/touchGestures';
import { getPredictedStrokeEnabled, setPredictedStrokeEnabled, subscribePredictedStroke } from '../engine/predictedStroke';
import {
  getSimpleMode,
  getSliderSideFlip,
  useToolPopoverMode,
  setToolPopoverMode,
  setSimpleMode,
  setSliderSideFlip,
  subscribeSimpleMode,
  subscribeSliderSideFlip,
} from './workspace/touchCanvasPrefs';
import {
  getTabletSnapshot, hasNativeTabletModes, setTabletPreference, startTabletStroke, subscribeTablet, type TabletMotion, type TabletPoint, type TabletStroke,
} from '../engine/tabletInput';
import type { TabletPreference } from '../../electron/tabletProtocol';
import { PressureCurveEditor } from './PressureCurveEditor';
import { ApiService } from '../services/api';
import { AtelierModal, modalButton } from './AtelierModal';
import { atelierConfirm } from './atelierDialogStore';
import { usePanelWindow } from './workspace/panelPopout';
import { PANEL_GROUPS } from './workspace/panelGroups';
import { dockActions, useDockLayout } from './workspace/dockStore';
import { getPanelDisplayTitle } from './workspace/panelIcons';
import {
  createSettingsSearchIndex,
  resolveInitialSettingsTab,
  SETTINGS_TAB_IDS,
  SETTINGS_TAB_LABELS,
  searchSettingsSections,
  type SettingsSection,
  type SettingsTab,
} from './workspace/settingsSections';
import {
  getWheelRotationSettings,
  resetWheelRotationSettings,
  setWheelRotationSettings,
  subscribeWheelRotationSettings,
  WHEEL_ROTATION_STEP_LIMITS,
} from '../utils/navigatorMath';
import {
  AUTOSAVE_MAX_MINUTES,
  AUTOSAVE_MIN_MINUTES,
  AUTOSAVE_PRESET_MINUTES,
  getAutoSaveSettings,
  setAutoSaveSettings,
  subscribeAutoSaveSettings,
} from '../services/autosaveSettings';
import {
  getProjectHistoryInFile,
  getProjectHistoryResolution,
  setProjectHistoryInFile,
  setProjectHistoryResolution,
  subscribeProjectHistoryInFile,
} from '../services/projectHistorySettings';
import { ALL_SUB_TOOLS, TOOL_CATEGORIES, getLocalizedCategoryLabel, getLocalizedSubTool } from './workspace/toolCatalog';
import {
  computeDefaultUndoMemoryBudgetBytes,
  detectConstrainedDevice,
  UNDO_BUDGET_MAX_MB,
  UNDO_BUDGET_MIN_MB,
} from '../engine/gpuProfile';
import {
  dispatchMemoryPressure,
  formatMegabytes,
  getMemoryTelemetrySnapshot,
  getPerformanceSettings,
  publishMemoryTelemetry,
  setPerformanceSettings,
  subscribeMemoryTelemetry,
  subscribePerformanceSettings,
  UNDO_MEMORY_BUDGET_PRESETS_MB,
} from '../services/performanceSettings';
import { OfflineSessionStore } from '../services/offlineStore';
import { buildDiagnostics } from '../services/diagnostics';
import { ExportEngine } from '../engine/ExportEngine';
import { LUMINA_APP_VERSION } from '../engine/LuminaProjectEngine';
import {
  getP2PNetworkSettings,
  setP2PNetworkSettings,
} from '../engine/p2p/p2pSettings';
import {
  DEFAULT_WEB_PORTAL_URL,
  getWebPortalUrl,
  resetWebPortalUrl,
  setWebPortalUrl,
} from '../utils/serverLinks';

import { OnboardingSettingsSection } from './onboarding/OnboardingSettingsSection';
import { CloudSyncPanel } from './cloudSync/CloudSyncPanel';

const SETTINGS_TAB_ICONS = {
  general: Sun,
  workspace: LayoutPanelLeft,
  drawing: Palette,
  pressure: PenTool,
  touch: Hand,
  shortcuts: Keyboard,
  backup: HardDrive,
  performance: Activity,
  server: Server,
  onboarding: GraduationCap,
  'cloud-sync': Cloud,
} satisfies Record<SettingsTab, typeof Sun>;

/**
 * 介面縮放 50–200 %. The slider applies when let go (the interface would otherwise resize under the
 * pointer while dragging); − / ＋ step 5 %, the box takes any whole percent.
 */
const UiScaleControl: React.FC = () => {
  const { t } = useI18n();
  const scale = useUiScale();
  const percent = Math.round(scale * 100);
  const [draft, setDraft] = useState<number | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const commit = (p: number) => {
    setDraft(null);
    if (Number.isFinite(p)) setUiScale(p / 100);
  };
  const shown = draft ?? percent;
  const min = Math.round(UI_SCALE_MIN * 100);
  const max = Math.round(UI_SCALE_MAX * 100);
  return (
    <div className="flex flex-col gap-2.5">
      <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-neutral-300">
        <ZoomIn className="h-3.5 w-3.5 text-indigo-400" />
        {t.settings.uiScale}
      </span>
      <div className="flex items-center gap-2">
        <button type="button" className="atelier-icon-btn h-8 w-8 shrink-0" aria-label={t.settings.scaleDown} title={t.settings.scaleDown}
          disabled={percent <= min} onClick={() => commit(Math.max(min, Math.ceil(percent / 5) * 5 - 5))}>
          <Minus className="h-4 w-4" />
        </button>
        <input type="range" min={min} max={max} step={1} value={shown} aria-label={t.settings.uiScale} className="min-w-0 flex-1"
          onChange={(e) => setDraft(Number(e.target.value))}
          onPointerUp={(e) => commit(Number((e.target as HTMLInputElement).value))}
          onKeyUp={(e) => commit(Number((e.target as HTMLInputElement).value))}
          onBlur={() => draft !== null && commit(draft)} />
        <button type="button" className="atelier-icon-btn h-8 w-8 shrink-0" aria-label={t.settings.scaleUp} title={t.settings.scaleUp}
          disabled={percent >= max} onClick={() => commit(Math.min(max, Math.floor(percent / 5) * 5 + 5))}>
          <Plus className="h-4 w-4" />
        </button>
        <label className="flex shrink-0 items-center gap-0.5 rounded-md border border-neutral-700 bg-neutral-900 px-1.5 text-xs text-neutral-200">
          <input type="number" min={min} max={max} step={1} inputMode="numeric" aria-label={t.settings.scalePercent}
            className="w-11 bg-transparent py-1 text-right tabular-nums outline-none"
            value={typed ?? String(shown)}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
            onBlur={() => { if (typed !== null) commit(Math.round(Number(typed))); setTyped(null); }} />
          %
        </label>
        <button type="button" className="atelier-btn shrink-0" disabled={percent === 100} onClick={() => commit(100)}>100%</button>
      </div>
    </div>
  );
};

const UiFontScaleControl: React.FC = () => {
  const { t: { settings } } = useI18n();
  const percent = Math.round(useUiFontScale() * 100);
  const min = Math.round(UI_FONT_SCALE_MIN * 100);
  const max = Math.round(UI_FONT_SCALE_MAX * 100);
  const commit = (value: number) => setUiFontScale(value / 100);

  return (
    <div className="flex flex-col gap-2.5">
      <span className="text-xs font-bold uppercase tracking-wider text-neutral-300">{settings.uiFontScale}</span>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex min-w-[120px] flex-1 items-center gap-2">
          <button type="button" className="atelier-icon-btn h-8 w-8 shrink-0" aria-label={settings.uiFontScaleDown}
            disabled={percent <= min} onClick={() => commit(percent - 5)}>
            <Minus className="h-4 w-4" />
          </button>
          <input type="range" data-testid="ui-font-scale-slider" min={min} max={max} step={1}
            value={percent} aria-label={settings.uiFontScale} aria-valuetext={`${percent}%`}
            className="min-w-0 flex-1" onChange={(e) => commit(e.currentTarget.valueAsNumber)} />
          <button type="button" className="atelier-icon-btn h-8 w-8 shrink-0" aria-label={settings.uiFontScaleUp}
            disabled={percent >= max} onClick={() => commit(percent + 5)}>
            <Plus className="h-4 w-4" />
          </button>
        </div>
        <label className="flex items-center gap-0.5 rounded-md border border-neutral-700 bg-neutral-900 px-1.5 text-xs text-neutral-200">
          <NumericDraftInput integer min={min} max={max} step={1} value={percent} onCommit={commit}
            aria-label={settings.uiFontScalePercent} className="w-[4ch] bg-transparent py-1 text-right tabular-nums outline-none" />
          %
        </label>
        <button type="button" className="atelier-btn shrink-0" data-testid="ui-font-scale-reset"
          aria-label={settings.uiFontScaleReset} disabled={percent === 100} onClick={() => setUiFontScale(UI_FONT_SCALE_DEFAULT)}>
          100%
        </button>
      </div>
      <p className="text-[11px] leading-normal text-neutral-400">{settings.uiFontScaleDesc}</p>
      <p className="rounded-md bg-neutral-900 px-3 py-2 text-sm leading-normal text-neutral-200">{settings.uiFontPreview}</p>
    </div>
  );
};

/** Controls html[data-motion] independently of the OS reduced-motion flag (defaults to 'on'). */
const MotionModeControl: React.FC = () => {
  const { t } = useI18n();
  const motionMode = useMotionMode();
  const options: Array<{ id: MotionMode; label: string }> = [
    { id: 'on', label: t.settings.motionOn },
    { id: 'auto', label: t.settings.motionAuto },
    { id: 'off', label: t.settings.motionOff },
  ];

  return (
    <div className="flex flex-col gap-2.5">
      <span className="text-xs font-bold text-neutral-300 uppercase tracking-wider flex items-center gap-1.5">
        <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
        {t.settings.motionTitle}
      </span>
      <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label={t.settings.motionTitle}>
        {options.map((opt) => {
          const active = motionMode === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={active}
              data-setting="motion-mode"
              data-motion-mode={opt.id}
              onClick={() => setMotionMode(opt.id)}
              className={`flex items-center justify-between gap-1.5 px-3 py-2 rounded-xl border text-xs font-medium transition ${
                active
                  ? 'bg-indigo-600/20 border-indigo-500 text-white'
                  : 'bg-neutral-900/60 border-neutral-800 text-neutral-400 hover:text-white hover:border-neutral-700'
              }`}
            >
              <span className="truncate">{opt.label}</span>
              {active && <Check className="w-3.5 h-3.5 shrink-0 text-indigo-400" />}
            </button>
          );
        })}
      </div>
      <p className="text-[11px] text-neutral-400">{t.settings.motionDesc}</p>
    </div>
  );
};

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Tab to show when the dialog opens (e.g. 'general' from the theme menu) */
  initialTab?: string;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  initialTab,
}) => {
  const { t, languagePreference, setLanguagePreference, setLanguage, theme } = useI18n();
  const [systemLanguage, setSystemLanguage] = useState(() => resolveSystemLanguage());
  useEffect(() => {
    if (!isOpen) return;
    const update = () => setSystemLanguage(resolveSystemLanguage());
    update();
    window.addEventListener('languagechange', update);
    return () => window.removeEventListener('languagechange', update);
  }, [isOpen]);
  const systemLanguageName = SUPPORTED_LANGUAGES.find(l => l.code === systemLanguage)?.nativeLabel ?? systemLanguage;
  const panelWin = usePanelWindow();
  const dockLayout = useDockLayout();
  const [activeTab, setActiveTab] = useState(() => resolveInitialSettingsTab(initialTab));
  const [settingsSearch, setSettingsSearch] = useState('');
  const [jumpTarget, setJumpTarget] = useState<Pick<SettingsSection, 'id' | 'tab'> | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const tabListRef = useRef<HTMLDivElement>(null);
  const settingsContentRef = useRef<HTMLDivElement>(null);
  const settingsId = useId();
  const [verticalTabs, setVerticalTabs] = useState(() => panelWin.matchMedia('(min-width: 640px)').matches);
  const searchIndex = useMemo(() => createSettingsSearchIndex(t), [t]);
  const searchResults = useMemo(() => searchSettingsSections(searchIndex, settingsSearch), [searchIndex, settingsSearch]);
  const [autoUpdateEnabled, setAutoUpdateEnabled] = useState<boolean>(() => getAutoUpdateCheckEnabled());
  const [updateChecking, setUpdateChecking] = useState(false);
  const [manualUpdateResult, setManualUpdateResult] = useState<UpdateCheckResult | null>(null);
  const currentAppVersion = getCurrentAppVersion();
  const handleManualUpdateCheck = async () => {
    if (updateChecking) return;
    setUpdateChecking(true);
    setSkippedUpdateVersion(null);
    try {
      const res = await checkForAppUpdate({ force: true });
      setManualUpdateResult(res);
    } finally {
      setUpdateChecking(false);
    }
  };
  useEffect(() => {
    if (isOpen) setActiveTab(resolveInitialSettingsTab(initialTab));
    setSettingsSearch('');
    setJumpTarget(null);
  }, [isOpen, initialTab]);

  useEffect(() => {
    const viewport = panelWin.matchMedia('(min-width: 640px)');
    const updateOrientation = () => setVerticalTabs(viewport.matches);
    updateOrientation();
    viewport.addEventListener('change', updateOrientation);
    return () => viewport.removeEventListener('change', updateOrientation);
  }, [panelWin]);

  useEffect(() => {
    const content = settingsContentRef.current;
    if (!isOpen || !content) return;
    tabListRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });

    const target = jumpTarget?.tab === activeTab
      ? content.querySelector<HTMLElement>(`[data-settings-section="${jumpTarget.id}"]`)
      : null;
    if (!target) {
      content.scrollTop = 0;
      return;
    }

    target.setAttribute('data-settings-highlighted', '');
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    const scrollTop = content.scrollTop + target.getBoundingClientRect().top - content.getBoundingClientRect().top;
    content.scrollTo({
      top: scrollTop - 12,
      behavior: isReducedMotion() || panelWin.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });

    const clearHighlight = () => target.removeAttribute('data-settings-highlighted');
    const timer = panelWin.setTimeout(clearHighlight, 1800);
    return () => {
      panelWin.clearTimeout(timer);
      clearHighlight();
    };
  }, [activeTab, isOpen, jumpTarget, panelWin]);

  // Shortcut Manager State
  const shortcutMgr = ShortcutManager.getInstance();
  const [shortcuts, setShortcuts] = useState<ShortcutItem[]>(() => shortcutMgr.getShortcuts());
  const [shortcutSearch, setShortcutSearch] = useState('');
  const [recordingActionId, setRecordingActionId] = useState<string | null>(null);
  // Keep the candidate visible after release until Enter confirms it.
  const [recordPreview, setRecordPreview] = useState<string>(() => t.settings.pressAnyKey);

  // Stylus Test Area State
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const testStroke = useRef<TabletStroke | null>(null);
  const lastTestPoint = useRef<{ x: number; y: number; radius: number } | null>(null);
  const simulatedTestPath = useRef<{ before: ImageData; points: Array<{ x: number; y: number; pressure: number }>; distance: number } | null>(null);
  const testMotionFrame = useRef(0);
  const testReleaseTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [pressureReading, setPressureReading] = useState({ raw: 0, mapped: 0, pointerType: '—' });
  const [pressureCurve, setPressureCurve] = useState(() => readStylusPressureCurve() ?? DEFAULT_PRESSURE_CURVE);
  const [globalPressureSmoothing, setGlobalPressureSmoothing] = useState(() => readGlobalPressureSmoothing());
  const updateGlobalPressureSmoothing = useCallback((next: number) => {
    setGlobalPressureSmoothing(next);
    saveGlobalPressureSmoothing(next);
  }, []);
  const updatePressureCurve = useCallback((curve: PressureCurveConfig) => {
    setPressureCurve(curve);
    saveStylusPressureCurve(curve);
  }, []);
  const tablet = useSyncExternalStore(subscribeTablet, getTabletSnapshot);
  const pressureTouchAsStylus = useSyncExternalStore(
    subscribePressureTouchAsStylus,
    getPressureTouchAsStylus,
    getPressureTouchAsStylus,
  );
  const [androidInputDiag, setAndroidInputDiag] = useState<string | null>(null);
  const refreshAndroidInputDiag = useCallback(() => {
    const mobile = typeof window !== 'undefined'
      ? (window as { atelierMobile?: { getInputDiagnostics?: () => Promise<Record<string, unknown>> } }).atelierMobile
      : undefined;
    if (!mobile?.getInputDiagnostics) return;
    void mobile.getInputDiagnostics().then((diag) => {
      if (!diag || typeof diag !== 'object') return;
      const toolNames = ['UNK', 'FINGER', 'STYLUS', 'MOUSE', 'ERASER', 'PALM'];
      const tool = toolNames[Number(diag.toolType)] ?? String(diag.toolType ?? '?');
      const eff = toolNames[Number(diag.promotedToolType)] ?? String(diag.promotedToolType ?? '?');
      const src = typeof diag.source === 'number' ? `0x${(diag.source >>> 0).toString(16)}` : '?';
      const rawP = Number(diag.rawPressure ?? 0).toFixed(3);
      const axisP = Number(diag.axisPressure ?? 0).toFixed(3);
      const normP = Number(diag.normalizedPressure ?? 0).toFixed(3);
      const range = diag.hasPressureRange
        ? `${Number(diag.rangeMin ?? 0).toFixed(2)}..${Number(diag.rangeMax ?? 1).toFixed(2)}`
        : 'none';
      const ext = diag.external ? 'ext' : 'int';
      const major = Number(diag.touchMajor ?? 0).toFixed(1);
      const dev = typeof diag.deviceName === 'string' && diag.deviceName ? diag.deviceName : `#${String(diag.deviceId ?? -1)}`;
      setAndroidInputDiag(
        `${tool}→${eff} | src=${src} ${ext} | p=${rawP} axis=${axisP} norm=${normP} (${range}) | maj=${major} | ${dev}`,
      );
    }).catch(() => {});
  }, []);
  useEffect(() => {
    if (isOpen && activeTab === 'pressure') refreshAndroidInputDiag();
  }, [isOpen, activeTab, pressureTouchAsStylus, refreshAndroidInputDiag]);
  const showBrushCrosshair = useSyncExternalStore(subscribeShowBrushCrosshair, getShowBrushCrosshair, getShowBrushCrosshair);
  const canvasCursorStyle = useSyncExternalStore(subscribeShowBrushCrosshair, getCanvasCursorStyle, getCanvasCursorStyle);
  const popupPaletteEnabled = useSyncExternalStore(subscribeDesktopPopupPaletteEnabled, getDesktopPopupPaletteEnabled, getDesktopPopupPaletteEnabled);
  const springToolKeys = useSyncExternalStore(subscribeSpringToolKeysEnabled, getSpringToolKeysEnabled, getSpringToolKeysEnabled);
  const popupPaletteTrigger = useSyncExternalStore(subscribeDesktopPopupPaletteTrigger, getDesktopPopupPaletteTrigger, getDesktopPopupPaletteTrigger);
  const quickShapeEnabled = useSyncExternalStore(subscribeQuickShapeEnabled, getQuickShapeEnabled, getQuickShapeEnabled);
  const quickShapeDelayMs = useSyncExternalStore(subscribeQuickShapeDelayMs, getQuickShapeDelayMs, getQuickShapeDelayMs);
  const quickShapeOptions = useSyncExternalStore(subscribeQuickShapeOptions, getQuickShapeOptions, getQuickShapeOptions);
  const touchGestures = useSyncExternalStore(subscribeTouchGestureSettings, getTouchGestureSettings, getTouchGestureSettings);
  const predictedStroke = useSyncExternalStore(subscribePredictedStroke, getPredictedStrokeEnabled, getPredictedStrokeEnabled);
  const simpleModePref = useSyncExternalStore(subscribeSimpleMode, getSimpleMode, getSimpleMode);
  const popoverMode = useToolPopoverMode();
  const popover = t.touchUi.toolPopover;
  const popoverCard = (
    <div className="flex flex-col gap-2.5 rounded-xl border border-neutral-800 p-3 text-xs">
      <h3 className="font-bold text-neutral-200">{popover.title}</h3>
      <p className="text-neutral-400">{popover.desc}</p>
      <div role="radiogroup" aria-label={popover.title} className="grid grid-cols-3 gap-1 rounded-lg bg-neutral-950/50 p-1">
        {(['click', 'long-press', 'off'] as const).map(mode => (
          <button key={mode} type="button" role="radio" aria-checked={popoverMode === mode}
            data-setting={`tool-popover-mode-${mode}`} onClick={() => setToolPopoverMode(mode)}
            className="rounded-md px-1 py-2 text-neutral-300 hover:bg-white/10 aria-checked:bg-indigo-500/30 aria-checked:text-indigo-100">
            {mode === 'long-press' ? popover.longPress : popover[mode]}
          </button>
        ))}
      </div>
      <p aria-live="polite" className="text-neutral-400">
        {popoverMode === 'click' ? popover.clickDesc : popoverMode === 'long-press' ? popover.longPressDesc : popover.offDesc}
      </p>
    </div>
  );
  const sliderSideFlip = useSyncExternalStore(subscribeSliderSideFlip, getSliderSideFlip, getSliderSideFlip);
  const wheelRotation = useSyncExternalStore(subscribeWheelRotationSettings, getWheelRotationSettings, getWheelRotationSettings);
  const autoSave = useSyncExternalStore(subscribeAutoSaveSettings, getAutoSaveSettings, getAutoSaveSettings);
  const projectHistoryInFile = useSyncExternalStore(subscribeProjectHistoryInFile, getProjectHistoryInFile, getProjectHistoryInFile);
  const projectHistoryResolution = useSyncExternalStore(subscribeProjectHistoryInFile, getProjectHistoryResolution, getProjectHistoryResolution);
  const perfSettings = useSyncExternalStore(subscribePerformanceSettings, getPerformanceSettings, getPerformanceSettings);
  const memoryTelemetry = useSyncExternalStore(subscribeMemoryTelemetry, getMemoryTelemetrySnapshot, getMemoryTelemetrySnapshot);
  const [memoryTrimNotice, setMemoryTrimNotice] = useState(false);
  const deviceProfile = detectConstrainedDevice();
  const autoUndoBudgetBytes = computeDefaultUndoMemoryBudgetBytes(deviceProfile);
  useEffect(() => {
    if (!isOpen || activeTab !== 'performance') return;
    let cancelled = false;
    void OfflineSessionStore.getStorageQuota().then((quota) => {
      if (!cancelled && quota) {
        publishMemoryTelemetry({
          storageUsageBytes: quota.usage,
          storageQuotaBytes: quota.quota,
          storageLowSpace: quota.lowSpace,
        });
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [isOpen, activeTab]);
  const desktopAutosave = typeof window !== 'undefined' ? (window as any).atelierDesktop?.autosave : undefined;
  const [defaultAutoSaveDir, setDefaultAutoSaveDir] = useState<string>('');
  useEffect(() => {
    if (!isOpen || !desktopAutosave?.getDefaultDir) return;
    let cancelled = false;
    void desktopAutosave.getDefaultDir().then((dir: string) => {
      if (!cancelled && typeof dir === 'string') setDefaultAutoSaveDir(dir);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [isOpen, desktopAutosave]);
  const settings = t.settings;
  const modeLabel = { browser: settings.tabletBrowser, ink: settings.tabletInk, wintab: 'WinTab' };
  const driverMessage = {
    disabled: '',
    'bridge-unavailable': settings.tabletBridgeUnavailable,
    'driver-missing': settings.tabletDriverMissing,
    'driver-unavailable': settings.tabletDriverUnavailable,
    'no-pressure-axis': settings.tabletNoAxis,
    'context-failed': settings.tabletContextFailed,
    ready: tablet.mode === 'wintab' ? '' : settings.tabletWaiting,
  }[tablet.driver];

  // Server URL
  const [customServerUrl, setCustomServerUrl] = useState<string>(() => {
    return localStorage.getItem('atelier_server_url') || '';
  });
  const [isUrlSaved, setIsUrlSaved] = useState<boolean>(false);

  // Fixed Web Portal URL (for cross-tunnel web auto-relogin via ECDSA)
  const [webPortalUrl, setWebPortalUrlInput] = useState<string>(() => getWebPortalUrl());
  const [isPortalSaved, setIsPortalSaved] = useState<boolean>(false);

  // Phase 2.5: P2P signaling & custom TURN settings
  const [p2pSignalingUrl, setP2PSignalingUrl] = useState<string>(() => getP2PNetworkSettings().signalingUrl);
  const [p2pTurnUrls, setP2PTurnUrls] = useState<string>(() => getP2PNetworkSettings().turnServers[0]?.urls || '');
  const [p2pTurnUsername, setP2PTurnUsername] = useState<string>(() => getP2PNetworkSettings().turnServers[0]?.username || '');
  const [p2pTurnCredential, setP2PTurnCredential] = useState<string>(() => getP2PNetworkSettings().turnServers[0]?.credential || '');
  const [p2pTrickleIce, setP2PTrickleIce] = useState<boolean>(() => getP2PNetworkSettings().trickleIce);
  const [isP2PSaved, setIsP2PSaved] = useState<boolean>(false);

  useEffect(() => {
    const unsub = shortcutMgr.subscribe(() => {
      setShortcuts(shortcutMgr.getShortcuts());
    });
    return unsub;
  }, []);

  // Key recording listener
  useEffect(() => {
    if (!isOpen || activeTab !== 'shortcuts') {
      setRecordingActionId(null);
      return;
    }
    if (!recordingActionId) return;
    setRecordPreview(t.settings.pressAnyKey);
    let candidate = '';

    const handleRecordKey = (e: KeyboardEvent) => {
      if (panelWin.document.querySelector('[data-atelier-dialog]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat) return;

      // Escape cancels recording
      if (e.key === 'Escape') {
        setRecordingActionId(null);
        return;
      }

      if (e.code === 'Enter' || e.code === 'NumpadEnter') {
        if (!candidate) return;
        shortcutMgr.setShortcut(recordingActionId, candidate);
        setRecordingActionId(null);
        return;
      }

      const combo = ShortcutManager.eventToCombo(e);
      if (!combo) return;
      if (ShortcutManager.isBrowserReserved(combo)) {
        candidate = '';
        setRecordPreview(`${shortcutMgr.getDisplayLabel(combo)} ${t.settings.shortcutBrowserReservedHint}`);
        return;
      }
      candidate = combo;
      setRecordPreview(shortcutMgr.getDisplayLabel(combo));
    };
    const handleRecordKeyUp = (e: KeyboardEvent) => {
      if (panelWin.document.querySelector('[data-atelier-dialog]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };

    panelWin.addEventListener('keydown', handleRecordKey, { capture: true });
    panelWin.addEventListener('keyup', handleRecordKeyUp, { capture: true });
    return () => {
      panelWin.removeEventListener('keydown', handleRecordKey, { capture: true });
      panelWin.removeEventListener('keyup', handleRecordKeyUp, { capture: true });
    };
  }, [recordingActionId, isOpen, activeTab, t.settings.pressAnyKey, t.settings.shortcutBrowserReservedHint, panelWin]);

  // Setup test canvas
  useEffect(() => {
    if (!isOpen || activeTab !== 'pressure' || !canvasRef.current) return;
    const canvas = canvasRef.current;
    simulatedTestPath.current = null;
    canvas.width = canvas.parentElement?.clientWidth || 400;
    canvas.height = 160;

    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = theme === 'dark' ? '#181920' : '#f8fafc';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
  }, [isOpen, activeTab, theme]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (testReleaseTimer.current !== undefined && testStroke.current) finishTestStroke(testStroke.current.pointerId);
    if (e.button !== 0 || testStroke.current) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* Capture requires a live pointer. */ }
    lastTestPoint.current = null;
    const stroke = startTabletStroke(e.nativeEvent);
    testStroke.current = stroke;
    if (!stroke.awaitingNativeStart) drawTestPressure([stroke.initialPoint], stroke);
    stroke.onMotionAvailable = () => {
      if (testMotionFrame.current) return;
      testMotionFrame.current = requestAnimationFrame(() => {
        testMotionFrame.current = 0;
        if (testStroke.current !== stroke) return;
        const motion = stroke.consumeMotion();
        if (motion) drawTestMotion(motion, stroke);
      });
    };
    if (stroke.hasNativeMotion) stroke.onMotionAvailable();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const stroke = testStroke.current;
    if (!stroke || stroke.pointerId !== e.pointerId || testReleaseTimer.current !== undefined) return;
    drawTestMotion(stroke.contactPoints(e.nativeEvent), stroke);
  };

  const drawTestMotion = ({ runs, lifted }: TabletMotion, stroke: TabletStroke, releaseEvent?: PointerEvent) => {
    if (!lastTestPoint.current && !stroke.hasNativeMotion && (lifted || runs.some(points => points.length))) {
      drawTestPressure([stroke.initialPoint], stroke);
    }
    runs.forEach((points, index) => {
      if (index > 0) {
        lastTestPoint.current = null;
        simulatedTestPath.current = null;
      }
      drawTestPressure(points, stroke);
    });
    if (lifted) {
      if (stroke.isSimulatedPressure) drawTestRelease(stroke, releaseEvent);
      finishTestStroke(stroke.pointerId);
    }
  };

  const drawTestPressure = (points: TabletPoint[], stroke: TabletStroke) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || points.length === 0) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    let reading = { raw: 0, mapped: 0, pointerType: '—' };
    ctx.fillStyle = theme === 'dark' ? '#818cf8' : '#4f46e5';
    if (stroke.isSimulatedPressure && !simulatedTestPath.current) {
      simulatedTestPath.current = { before: ctx.getImageData(0, 0, canvas.width, canvas.height), points: [], distance: 0 };
    }
    for (const point of points) {
      const { raw, normalized } = stroke.pressure(point);
      const mapped = evaluatePressureCurve(normalized, stroke.curve ?? pressureCurve);
      reading = { raw, mapped, pointerType: stroke.isPen ? 'pen' : point.pointerType || 'mouse' };
      const x = point.clientX - rect.left;
      const y = point.clientY - rect.top;
      const path = stroke.isSimulatedPressure ? simulatedTestPath.current : null;
      if (path) {
        const last = path.points.at(-1);
        if (last) path.distance += Math.hypot(x - last.x, y - last.y);
        path.points.push({ x, y, pressure: normalized });
      }
      paintTestPoint(ctx, x * canvas.width / rect.width, y * canvas.height / rect.height, mapped);
    }
    setPressureReading(reading);
  };

  const paintTestPoint = (ctx: CanvasRenderingContext2D, x: number, y: number, mapped: number) => {
    const radius = Math.max(0.5, mapped * 18);
    const previous = lastTestPoint.current;
    if (previous) {
      const dx = x - previous.x;
      const dy = y - previous.y;
      const distance = Math.hypot(dx, dy);
      if (distance > 0) {
        const nx = -dy / distance;
        const ny = dx / distance;
        ctx.beginPath();
        ctx.moveTo(previous.x + nx * previous.radius, previous.y + ny * previous.radius);
        ctx.lineTo(x + nx * radius, y + ny * radius);
        ctx.lineTo(x - nx * radius, y - ny * radius);
        ctx.lineTo(previous.x - nx * previous.radius, previous.y - ny * previous.radius);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    lastTestPoint.current = { x, y, radius };
  };

  const drawTestRelease = (stroke: TabletStroke, event?: PointerEvent) => {
    const { normalized: pressure } = stroke.releasePressure(event);
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    const path = simulatedTestPath.current;
    const last = path?.points.at(-1);
    if (!canvas || !ctx || !path || !last) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const end = event && !stroke.hasNativeMotion
      ? { x: event.clientX - rect.left, y: event.clientY - rect.top, pressure }
      : { ...last, pressure };
    const short = path.distance + Math.hypot(end.x - last.x, end.y - last.y) < 4;
    const leadOutLength = stroke.simulatedLeadOutLength;
    ctx.fillStyle = theme === 'dark' ? '#818cf8' : '#4f46e5';
    if (!short && leadOutLength <= 0) {
      paintTestPoint(ctx, end.x * canvas.width / rect.width, end.y * canvas.height / rect.height,
        evaluatePressureCurve(pressure, pressureCurve));
      return;
    }
    ctx.putImageData(path.before, 0, 0);
    lastTestPoint.current = null;
    const points = short ? [end] : applySimulatedReleaseTaper([...path.points, end], leadOutLength, pressure);
    for (const point of points) {
      paintTestPoint(ctx, point.x * canvas.width / rect.width, point.y * canvas.height / rect.height,
        evaluatePressureCurve(point.pressure, pressureCurve));
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const stroke = testStroke.current;
    if (stroke?.pointerId !== e.pointerId || testReleaseTimer.current !== undefined) return;
    if (e.type === 'pointerup') {
      const waitForNative = stroke.hasNativeMotion || stroke.awaitingNativeStart;
      const motion = stroke.contactPoints(e.nativeEvent, waitForNative);
      if (waitForNative && (!motion.lifted || !stroke.hasNativeMotion)) {
        drawTestMotion({ ...motion, lifted: false }, stroke);
        testReleaseTimer.current = setTimeout(() => {
          if (testStroke.current !== stroke) return;
          drawTestMotion(stroke.contactPoints(e.nativeEvent), stroke, e.nativeEvent);
        }, 32);
        return;
      }
      drawTestMotion(motion, stroke, e.nativeEvent);
    }
    finishTestStroke(e.pointerId);
  };

  const finishTestStroke = (pointerId: number) => {
    if (testStroke.current?.pointerId !== pointerId) return;
    clearTimeout(testReleaseTimer.current);
    testReleaseTimer.current = undefined;
    cancelAnimationFrame(testMotionFrame.current);
    testMotionFrame.current = 0;
    testStroke.current.finish();
    testStroke.current = null;
    lastTestPoint.current = null;
    simulatedTestPath.current = null;
    setPressureReading((reading) => ({ ...reading, raw: 0, mapped: 0 }));
    refreshAndroidInputDiag();
  };

  useEffect(() => () => {
    clearTimeout(testReleaseTimer.current);
    testReleaseTimer.current = undefined;
    cancelAnimationFrame(testMotionFrame.current);
    testMotionFrame.current = 0;
    testStroke.current?.finish();
    testStroke.current = null;
    simulatedTestPath.current = null;
  }, [isOpen, activeTab]);

  const handleClearTestArea = () => {
    if (testStroke.current) finishTestStroke(testStroke.current.pointerId);
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = theme === 'dark' ? '#181920' : '#f8fafc';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    setPressureReading((reading) => ({ ...reading, raw: 0, mapped: 0 }));
    refreshAndroidInputDiag();
  };

  const handleSaveServerUrl = () => {
    ApiService.setServerUrl(customServerUrl);
    setIsUrlSaved(true);
    setTimeout(() => setIsUrlSaved(false), 2000);
  };

  const handleSaveWebPortalUrl = () => {
    const saved = setWebPortalUrl(webPortalUrl);
    setWebPortalUrlInput(saved);
    setIsPortalSaved(true);
    setTimeout(() => setIsPortalSaved(false), 2000);
  };

  const handleResetWebPortalUrl = () => {
    const def = resetWebPortalUrl();
    setWebPortalUrlInput(def);
    setIsPortalSaved(true);
    setTimeout(() => setIsPortalSaved(false), 2000);
  };

  const handleSaveP2PSettings = () => {
    const trimmedUrls = p2pTurnUrls.trim();
    setP2PNetworkSettings({
      signalingUrl: p2pSignalingUrl.trim(),
      trickleIce: p2pTrickleIce,
      turnServers: trimmedUrls
        ? [
            {
              urls: trimmedUrls,
              ...(p2pTurnUsername.trim() ? { username: p2pTurnUsername.trim() } : {}),
              ...(p2pTurnCredential.trim() ? { credential: p2pTurnCredential.trim() } : {}),
            },
          ]
        : [],
    });
    setIsP2PSaved(true);
    setTimeout(() => setIsP2PSaved(false), 2000);
  };

  if (!isOpen) return null;

  const languages: Array<{ code: Language; name: string; flag: string }> = [
    { code: 'zh-TW', name: '繁體中文 (Traditional Chinese)', flag: '🇹🇼' },
    { code: 'zh-CN', name: '简体中文 (Simplified Chinese)', flag: '🇨🇳' },
    { code: 'en-US', name: 'English (US)', flag: '🇺🇸' },
    { code: 'ja-JP', name: '日本語 (Japanese)', flag: '🇯🇵' },
  ];

  // Conflict detection
  const comboCounts = new Map<string, number>();
  for (const s of shortcuts) {
    if (s.currentCombo) {
      comboCounts.set(s.currentCombo, (comboCounts.get(s.currentCombo) || 0) + 1);
    }
  }

  const normalizeShortcut = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s*\+\s*/g, '+');
  const query = normalizeShortcut(shortcutSearch.trim()).split(/\s+/).filter(Boolean);
  const categoryLabels = {
    toolbox: t.settings.shortcutCatTools,
    layers: t.settings.shortcutCatLayers,
    filters: t.settings.shortcutCatFilterTransform,
    studio: t.settings.shortcutCatAssistStudio,
    actions: t.settings.shortcutCatEdit,
    navigation: t.settings.shortcutCatViewVoice,
    voice: t.settings.shortcutCatViewVoice,
    plugins: t.settings.shortcutCatPlugins,
  };
  const toolboxShortcutText = (shortcut: ShortcutItem) => {
    if (shortcut.id === 'tool_resize') return { label: t.tools.resizeCanvas, hint: '' };
    if (shortcut.toolScope === 'category') {
      const category = TOOL_CATEGORIES.find((item) => item.shortcutId === shortcut.id);
      if (category) {
        const subTools = category.subTools.map((sub) => getLocalizedSubTool(sub.id, t));
        return {
          label: getLocalizedCategoryLabel(category.id, t),
          hint: subTools.length === 1 ? subTools[0].hint : subTools.map((sub) => sub.label).join(' / '),
        };
      }
    } else {
      const subTool = ALL_SUB_TOOLS.find((sub) => sub.shortcutId === shortcut.id);
      if (subTool) return getLocalizedSubTool(subTool.id, t);
    }
    return localizeShortcut(shortcut, t);
  };
  const studioShortcutText = (shortcut: ShortcutItem) => {
    switch (shortcut.id) {
      case 'action_studio_navigator':
        return { label: getPanelDisplayTitle('navigator', t), hint: t.settings.shortcutNavigatorDesc };
      case 'action_studio_subview':
        return { label: t.subView.title, hint: t.settings.shortcutSubViewDesc };
      case 'action_studio_mirror_view':
        return { label: t.mirrorView.title, hint: t.mirrorView.shortcutDesc };
      case 'action_studio_history_panel':
        return { label: t.history.title, hint: t.history.shortcutDesc };
      case 'action_studio_popup_palette':
        return { label: t.studio.popupPaletteTitle, hint: t.settings.shortcutPopupPaletteDesc };
      default:
        return localizeShortcut(shortcut, t);
    }
  };
  const filterShortcutText = (shortcut: ShortcutItem) => shortcut.id === 'action_filter_puppet_warp'
    ? { label: t.puppetWarp.title, hint: t.puppetWarp.shortcutDesc }
    : localizeShortcut(shortcut, t);
  const navigationShortcutText = (shortcut: ShortcutItem) => shortcut.id === 'action_view_wrap_around'
    ? { label: t.settings.shortcutWrapAroundName, hint: t.settings.shortcutWrapAroundDesc }
    : localizeShortcut(shortcut, t);
  const layerShortcutText = (shortcut: ShortcutItem) => shortcut.id === 'action_layer_search'
    ? { label: t.layerSearch.title, hint: t.layerSearch.shortcutDesc }
    : localizeShortcut(shortcut, t);
  const matchingShortcuts = query.length ? shortcuts.filter((shortcut) => {
    const toolboxTerms = shortcut.category === 'toolbox' ? toolboxShortcutText(shortcut) : null;
    const studioTerms = shortcut.category === 'studio' ? studioShortcutText(shortcut) : null;
    const filterTerms = shortcut.category === 'filters' ? filterShortcutText(shortcut) : null;
    const navigationTerms = shortcut.category === 'navigation' ? navigationShortcutText(shortcut) : null;
    const layerTerms = shortcut.category === 'layers' ? layerShortcutText(shortcut) : null;
    const toolboxSectionTerms = shortcut.toolScope === 'category'
      ? `${t.settings.shortcutCatToolCategories} 分類 分类 category categories`
      : `${t.settings.shortcutCatSubTools} 子工具 sub-tool subtool`;
    const { label, hint } = localizeShortcut(shortcut, t);
    const haystack = normalizeShortcut([
      shortcut.name, shortcut.description, shortcut.id.replace(/_/g, ' '), categoryLabels[shortcut.category],
      label, hint,
      toolboxTerms?.label, toolboxTerms?.hint, toolboxTerms && toolboxSectionTerms,
      studioTerms?.label, studioTerms?.hint,
      filterTerms?.label, filterTerms?.hint,
      navigationTerms?.label, navigationTerms?.hint,
      layerTerms?.label, layerTerms?.hint,
      shortcut.currentCombo, shortcutMgr.getDisplayLabel(shortcut.currentCombo),
    ].join(' '));
    return query.every((term) => haystack.includes(term));
  }) : shortcuts;
  const toolboxShortcuts = matchingShortcuts.filter((s) => s.category === 'toolbox');
  const toolboxSections = [
    {
      id: 'tool-categories',
      title: t.settings.shortcutCatToolCategories,
      description: t.settings.shortcutCatToolCategoriesDesc,
      shortcuts: toolboxShortcuts.filter((s) => s.toolScope === 'category'),
    },
    {
      id: 'tool-subtools',
      title: t.settings.shortcutCatSubTools,
      description: t.settings.shortcutCatSubToolsDesc,
      shortcuts: toolboxShortcuts.filter((s) => s.toolScope !== 'category'),
    },
  ];
  const layerShortcuts = matchingShortcuts.filter((s) => s.category === 'layers');
  const filterShortcuts = matchingShortcuts.filter((s) => s.category === 'filters');
  const studioShortcuts = matchingShortcuts.filter((s) => s.category === 'studio');
  const actionShortcuts = matchingShortcuts.filter((s) => s.category === 'actions');
  const navShortcuts = matchingShortcuts.filter((s) => s.category === 'navigation');
  const voiceShortcuts = matchingShortcuts.filter((s) => s.category === 'voice');
  const pluginShortcuts = matchingShortcuts.filter((s) => s.category === 'plugins');

  const selectTab = (tab: SettingsTab) => {
    setJumpTarget(null);
    setActiveTab(tab);
  };

  const jumpToSection = (section: SettingsSection) => {
    setActiveTab(section.tab);
    if (section.tab === 'shortcuts') setShortcutSearch('');
    setSettingsSearch('');
    setJumpTarget({ id: section.id, tab: section.tab });
  };

  const handleTabKeys = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const previousKey = verticalTabs ? 'ArrowUp' : 'ArrowLeft';
    const nextKey = verticalTabs ? 'ArrowDown' : 'ArrowRight';
    const lastIndex = SETTINGS_TAB_IDS.length - 1;
    let nextIndex: number;
    switch (event.key) {
      case previousKey: nextIndex = index === 0 ? lastIndex : index - 1; break;
      case nextKey: nextIndex = index === lastIndex ? 0 : index + 1; break;
      case 'Home': nextIndex = 0; break;
      case 'End': nextIndex = lastIndex; break;
      default: return;
    }
    event.preventDefault();
    const tab = SETTINGS_TAB_IDS[nextIndex];
    selectTab(tab);
    tabListRef.current?.querySelector<HTMLButtonElement>(`[data-settings-tab="${tab}"]`)?.focus({ preventScroll: true });
  };

  return (
    <AtelierModal
      title={t.settings.title}
      icon={<Sliders />}
      width="2xl"
      flush
      bodyClassName="flex flex-col overflow-hidden"
      closeOnEsc={!recordingActionId}
      onClose={onClose}
      footer={<button type="button" onClick={onClose} className={modalButton.secondary}>{t.common.close}</button>}
      toolbar={
        <div className="shrink-0 border-b border-neutral-800 px-4 py-2.5 text-xs sm:px-5">
          <div className="relative">
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
            <input
              ref={searchInputRef}
              type="search"
              data-testid="settings-search-input"
              value={settingsSearch}
              onChange={(event) => setSettingsSearch(event.target.value)}
              onFocus={() => setRecordingActionId(null)}
              aria-label={settings.searchPlaceholder}
              placeholder={settings.searchPlaceholder}
              className="atelier-field h-9 w-full pl-9 pr-10 text-sm [&::-webkit-search-cancel-button]:appearance-none"
            />
            {settingsSearch && (
              <button
                type="button"
                aria-label={settings.searchClear}
                title={settings.searchClear}
                className="atelier-icon-btn absolute right-1 top-1/2 h-7 w-7 -translate-y-1/2"
                onClick={() => { setSettingsSearch(''); searchInputRef.current?.focus(); }}
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          {settingsSearch.trim() && (
            <div data-testid="settings-search-results" className="mt-2">
              <p role="status" className="px-1 pb-1.5 text-neutral-400">
                {searchResults.length
                  ? settings.searchResultCount.replace('{count}', String(searchResults.length))
                  : settings.searchNoResults}
              </p>
              {searchResults.length > 0 && (
                <ul className="grid max-h-[min(16rem,32dvh)] gap-1.5 overflow-y-auto overscroll-contain p-1">
                  {searchResults.map((result) => (
                    <li key={result.id}>
                      <button type="button" onClick={() => jumpToSection(result)}
                        className="flex w-full flex-col items-start gap-1 rounded-lg border border-neutral-800 bg-neutral-900/60 px-3 py-2 text-left transition hover:border-indigo-500/60 hover:bg-neutral-800">
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="font-semibold text-white">{result.title}</span>
                          <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] text-indigo-200">
                            {settings[SETTINGS_TAB_LABELS[result.tab]]}
                          </span>
                        </span>
                        <span className="text-[11px] text-neutral-400">{result.description}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      }
    >
      <div className="flex h-[min(36rem,70dvh)] min-h-0 min-w-0 flex-col sm:flex-row">
        <div
          ref={tabListRef}
          role="tablist"
          aria-label={settings.tablistAria}
          aria-orientation={verticalTabs ? 'vertical' : 'horizontal'}
          className="flex shrink-0 gap-1 overflow-x-auto border-b border-neutral-800 bg-neutral-950/25 p-2 sm:w-48 sm:flex-col sm:overflow-x-hidden sm:overflow-y-auto sm:overscroll-contain sm:border-b-0 sm:border-r"
        >
          {SETTINGS_TAB_IDS.map((tab, index) => {
            const Icon = SETTINGS_TAB_ICONS[tab];
            const selected = activeTab === tab;
            return (
              <button
                key={tab}
                id={`${settingsId}-tab-${tab}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`${settingsId}-panel`}
                tabIndex={selected ? 0 : -1}
                data-settings-tab={tab}
                data-testid={tab === 'onboarding' ? 'settings-tab-onboarding' : undefined}
                onClick={() => selectTab(tab)}
                onKeyDown={(event) => handleTabKeys(event, index)}
                className={`flex shrink-0 items-center gap-2 rounded-lg border px-2.5 py-2 text-left font-medium transition ${selected
                  ? 'border-indigo-500/50 bg-indigo-500/15 text-white'
                  : 'border-transparent text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200'}`}
              >
                <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
                <span>{settings[SETTINGS_TAB_LABELS[tab]]}</span>
              </button>
            );
          })}
        </div>
        <div
          ref={settingsContentRef}
          id={`${settingsId}-panel`}
          role="tabpanel"
          aria-labelledby={`${settingsId}-tab-${activeTab}`}
          tabIndex={0}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5 [&_[data-settings-highlighted]]:rounded-lg [&_[data-settings-highlighted]]:outline [&_[data-settings-highlighted]]:outline-2 [&_[data-settings-highlighted]]:outline-offset-4 [&_[data-settings-highlighted]]:outline-indigo-400"
        >
          {activeTab === 'shortcuts' && (
            <div className="flex flex-col gap-4">
              <div data-settings-section="shortcuts" className="flex flex-col gap-4">
                <div className="flex items-center justify-between pb-2 border-b border-neutral-800">
                  <div>
                    <h4 className="text-xs font-bold text-white">{t.settings.shortcutCustomTitle}</h4>
                    <p className="text-[11px] text-neutral-400">
                      {t.settings.shortcutCustomDesc}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      if (await atelierConfirm(t.settings.resetShortcutsConfirm, { tone: 'danger', targetWindow: panelWin })) shortcutMgr.resetToDefaults();
                    }}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-[11px] text-neutral-300 hover:text-white border border-neutral-700 transition"
                    title={t.settings.resetShortcutsTitle}
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>{t.settings.resetShortcuts}</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-neutral-800 bg-neutral-900/60 px-3 py-2.5">
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-xs font-medium text-white">{t.settings.shortcutPresetAnim}</span>
                    <span className="text-[11px] text-neutral-400">{t.settings.shortcutPresetAnimDesc}</span>
                  </span>
                  <button type="button" data-setting="shortcut-preset-animation"
                    onClick={async () => {
                      if (!await atelierConfirm(t.settings.shortcutPresetAnimConfirm, { targetWindow: panelWin })) return;
                      shortcutMgr.applyPreset(ANIMATION_SHORTCUT_PRESET);
                    }}
                    className="shrink-0 rounded-lg border border-neutral-700 bg-neutral-800 px-2.5 py-1 text-[11px] text-neutral-200 transition hover:bg-neutral-700 hover:text-white">
                    {t.settings.shortcutPresetApply}
                  </button>
                </div>

                <label className="relative">
                  <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
                  <input type="search" value={shortcutSearch} onChange={(event) => setShortcutSearch(event.target.value)}
                    onFocus={() => setRecordingActionId(null)} aria-label={t.settings.shortcutSearch}
                    placeholder={t.settings.shortcutSearch} className="atelier-field h-9 w-full pl-9 pr-3 text-sm" />
                </label>
                {matchingShortcuts.length === 0 && <p role="status" className="text-xs text-neutral-400">{t.settings.shortcutSearchEmpty}</p>}
              </div>

              <label data-settings-section="spring-tool-keys"
                className="flex cursor-pointer items-start justify-between gap-3 rounded-xl border border-neutral-800 bg-neutral-900/60 px-3 py-2.5 text-xs text-neutral-200">
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-medium text-white">{t.settings.springToolKeys}</span>
                  <span className="text-[11px] text-neutral-400">{t.settings.springToolKeysDesc}</span>
                </span>
                <input
                  type="checkbox"
                  data-setting="spring-tool-keys"
                  checked={springToolKeys}
                  onChange={(event) => setSpringToolKeysEnabled(event.target.checked)}
                  className="mt-0.5 shrink-0"
                />
              </label>

              {/* TourBox: its console maps every control to a key; this is the layout, with the keys in use now */}
              {query.length === 0 && (() => {
                const rows: Array<[string, string, string]> = [
                  ['旋鈕 Knob ↺ / ↻', '筆刷大小 − / +', 'action_brush_smaller|action_brush_larger'],
                  ['滾輪 Scroll ↑ / ↓', '放大 / 縮小', 'action_zoom_in|action_zoom_out'],
                  ['轉盤 Dial ↺ / ↻', '畫布左轉 / 右轉 15°', 'action_view_rotate_left|action_view_rotate_right'],
                  ['旋鈕按下', '重設視角（符合視窗）', 'action_reset_view'],
                  ['滾輪按下', '左右翻轉畫面', 'action_view_flip'],
                  ['十字鍵 ↑ / ↓', '筆刷不透明度 + / −', 'action_brush_opacity_up|action_brush_opacity_down'],
                  ['十字鍵 ← / →', '動畫上一格 / 下一格', 'action_anim_prev_frame|action_anim_next_frame'],
                  ['Tour 鍵', '動畫播放／暫停', 'action_anim_play'],
                  ['C1 / C2', '復原 / 重做', 'action_undo|action_redo'],
                  ['短鍵 Short', '筆刷', 'tool_brush'],
                  ['頂鍵 Top', '橡皮擦', 'tool_eraser'],
                  ['側鍵 Side', '滴管', 'tool_eyedropper'],
                  ['高鍵 Tall（按住）', '平移畫布', ''],
                ];
                const keyOf = (ids: string) => (ids ? ids.split('|').map((id) => shortcutMgr.getDisplayLabel(shortcutMgr.getComboForAction(id)) || t.settings.shortcutNotSet).join(' / ') : '空白鍵（按住）');
                const text = ['Lumina Drift × TourBox 設定（在 TourBox Console 為瀏覽器／Lumina Drift 建一個預設，每個控制項設成下面的按鍵）', ...rows.map(([c, a, ids]) => `${c}：${a} → ${keyOf(ids)}`)].join('\n');
                return (
                  <details data-settings-section="tourbox" className="rounded-xl border border-neutral-800 bg-neutral-900/60 p-3" open>
                    <summary className="cursor-pointer text-xs font-bold text-white">{t.settings.tourboxTitle}</summary>
                    <p className="mt-1 text-[11px] text-neutral-400">
                      {t.settings.tourboxDesc}
                    </p>
                    <table className="mt-2 w-full text-[11px]">
                      <tbody>
                        {rows.map(([control, action, ids]) => (
                          <tr key={control} className="border-t border-neutral-800/70">
                            <td className="py-1 pr-2 text-neutral-300">{control}</td>
                            <td className="py-1 pr-2 text-neutral-400">{action}</td>
                            <td className="py-1 text-right font-mono text-indigo-300">{keyOf(ids)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <button type="button" onClick={() => { void navigator.clipboard?.writeText(text).catch(() => undefined); }}
                      className="mt-2 rounded-lg border border-neutral-700 bg-neutral-800 px-2.5 py-1 text-[11px] text-neutral-200 hover:bg-neutral-700">
                      複製對照表
                    </button>
                  </details>
                );
              })()}

              <div data-settings-section="tablet-express-keys">
                <TabletExpressKeysSection />
              </div>

              <div data-settings-section="gamepad">
                <GamepadSettingsSection />
              </div>

              {toolboxSections.map((section) => section.shortcuts.length > 0 && (
                <section key={section.id} data-shortcut-section={section.id} className="flex flex-col gap-2">
                  <div>
                    <h4 className="text-[11px] font-bold text-indigo-400 uppercase tracking-wider">{section.title}</h4>
                    <p className="text-[11px] text-neutral-400">{section.description}</p>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {section.shortcuts.map((s) => {
                      const isRecording = recordingActionId === s.id;
                      const hasConflict = (comboCounts.get(s.currentCombo) || 0) > 1 || ShortcutManager.isBrowserReserved(s.currentCombo);
                      const { label, hint } = toolboxShortcutText(s);

                      return (
                        <div
                          key={s.id}
                          data-shortcut-id={s.id}
                          className="flex items-center justify-between p-2.5 rounded-xl bg-neutral-900/80 border border-neutral-800/80 hover:border-neutral-700 text-xs"
                        >
                          <div className="min-w-0 pr-2">
                            <span className="font-semibold text-white block truncate">{label}</span>
                            {hint && <span className="text-[10px] text-neutral-500 block">{hint}</span>}
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {hasConflict && (
                              <span title={ShortcutManager.isBrowserReserved(s.currentCombo) ? t.settings.shortcutBrowserReserved : t.settings.shortcutConflict} className="text-amber-400">
                                <AlertCircle className="w-3.5 h-3.5" />
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => setRecordingActionId(isRecording ? null : s.id)}
                              className={`px-3 py-1 rounded-lg font-mono text-xs font-bold transition shadow-sm ${
                                isRecording
                                  ? 'bg-indigo-600 text-white animate-pulse ring-2 ring-indigo-400'
                                  : 'bg-neutral-800 hover:bg-neutral-700 text-neutral-200 border border-neutral-700'
                              }`}
                            >
                              {isRecording ? recordPreview : shortcutMgr.getDisplayLabel(s.currentCombo) || t.settings.shortcutNotSet}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}

              {/* Category 2: Layer & Group Management */}
              {layerShortcuts.length > 0 && (
                <div className="flex flex-col gap-2 pt-2">
                  <span className="text-[11px] font-bold text-indigo-400 uppercase tracking-wider">
                    {t.settings.shortcutCatLayers}
                  </span>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {layerShortcuts.map((s) => {
                      const isRecording = recordingActionId === s.id;
                      const hasConflict = (comboCounts.get(s.currentCombo) || 0) > 1 || ShortcutManager.isBrowserReserved(s.currentCombo);
                      const { label, hint } = layerShortcutText(s);

                      return (
                        <div
                          key={s.id}
                          className="flex items-center justify-between p-2.5 rounded-xl bg-neutral-900/80 border border-neutral-800/80 hover:border-neutral-700 text-xs"
                        >
                          <div className="min-w-0 pr-2">
                            <span className="font-semibold text-white block truncate">{label}</span>
                            <span className="text-[10px] text-neutral-500 block truncate">{hint}</span>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {hasConflict && (
                              <span title={ShortcutManager.isBrowserReserved(s.currentCombo) ? t.settings.shortcutBrowserReserved : t.settings.shortcutConflict} className="text-amber-400">
                                <AlertCircle className="w-3.5 h-3.5" />
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => setRecordingActionId(isRecording ? null : s.id)}
                              className={`px-3 py-1 rounded-lg font-mono text-xs font-bold transition shadow-sm ${
                                isRecording
                                  ? 'bg-indigo-600 text-white animate-pulse ring-2 ring-indigo-400'
                                  : 'bg-neutral-800 hover:bg-neutral-700 text-neutral-200 border border-neutral-700'
                              }`}
                            >
                              {isRecording ? recordPreview : shortcutMgr.getDisplayLabel(s.currentCombo) || t.settings.shortcutNotSet}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Category 3: Color & Advanced Filters */}
              {filterShortcuts.length > 0 && (
                <div className="flex flex-col gap-2 pt-2">
                  <span className="text-[11px] font-bold text-indigo-400 uppercase tracking-wider">
                    {t.settings.shortcutCatFilterTransform}
                  </span>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {filterShortcuts.map((s) => {
                      const isRecording = recordingActionId === s.id;
                      const hasConflict = (comboCounts.get(s.currentCombo) || 0) > 1 || ShortcutManager.isBrowserReserved(s.currentCombo);
                      const { label, hint } = filterShortcutText(s);

                      return (
                        <div
                          key={s.id}
                          className="flex items-center justify-between p-2.5 rounded-xl bg-neutral-900/80 border border-neutral-800/80 hover:border-neutral-700 text-xs"
                        >
                          <div className="min-w-0 pr-2">
                            <span className="font-semibold text-white block truncate">{label}</span>
                            <span className="text-[10px] text-neutral-500 block truncate">{hint}</span>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {hasConflict && (
                              <span title={ShortcutManager.isBrowserReserved(s.currentCombo) ? t.settings.shortcutBrowserReserved : t.settings.shortcutConflict} className="text-amber-400">
                                <AlertCircle className="w-3.5 h-3.5" />
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => setRecordingActionId(isRecording ? null : s.id)}
                              className={`px-3 py-1 rounded-lg font-mono text-xs font-bold transition shadow-sm ${
                                isRecording
                                  ? 'bg-indigo-600 text-white animate-pulse ring-2 ring-indigo-400'
                                  : 'bg-neutral-800 hover:bg-neutral-700 text-neutral-200 border border-neutral-700'
                              }`}
                            >
                              {isRecording ? recordPreview : shortcutMgr.getDisplayLabel(s.currentCombo) || t.settings.shortcutNotSet}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Category 4: Creative Studio & Rulers */}
              {studioShortcuts.length > 0 && (
                <div className="flex flex-col gap-2 pt-2">
                  <span className="text-[11px] font-bold text-indigo-400 uppercase tracking-wider">
                    {t.settings.shortcutCatAssistStudio}
                  </span>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {studioShortcuts.map((s) => {
                      const isRecording = recordingActionId === s.id;
                      const hasConflict = (comboCounts.get(s.currentCombo) || 0) > 1 || ShortcutManager.isBrowserReserved(s.currentCombo);
                      const { label, hint } = studioShortcutText(s);

                      return (
                        <div
                          key={s.id}
                          className="flex items-center justify-between p-2.5 rounded-xl bg-neutral-900/80 border border-neutral-800/80 hover:border-neutral-700 text-xs"
                        >
                          <div className="min-w-0 pr-2">
                            <span className="font-semibold text-white block truncate">{label}</span>
                            <span className="text-[10px] text-neutral-500 block truncate">{hint}</span>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {hasConflict && (
                              <span title={ShortcutManager.isBrowserReserved(s.currentCombo) ? t.settings.shortcutBrowserReserved : t.settings.shortcutConflict} className="text-amber-400">
                                <AlertCircle className="w-3.5 h-3.5" />
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => setRecordingActionId(isRecording ? null : s.id)}
                              className={`px-3 py-1 rounded-lg font-mono text-xs font-bold transition shadow-sm ${
                                isRecording
                                  ? 'bg-indigo-600 text-white animate-pulse ring-2 ring-indigo-400'
                                  : 'bg-neutral-800 hover:bg-neutral-700 text-neutral-200 border border-neutral-700'
                              }`}
                            >
                              {isRecording ? recordPreview : shortcutMgr.getDisplayLabel(s.currentCombo) || t.settings.shortcutNotSet}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Category 5: Actions & History */}
              <div className={actionShortcuts.length ? 'flex flex-col gap-2 pt-2' : 'hidden'}>
                <span className="text-[11px] font-bold text-indigo-400 uppercase tracking-wider">
                  {t.settings.shortcutCatEdit}
                </span>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {actionShortcuts.map((s) => {
                    const { label, hint } = localizeShortcut(s, t);
                    const isRecording = recordingActionId === s.id;
                    const hasConflict = (comboCounts.get(s.currentCombo) || 0) > 1 || ShortcutManager.isBrowserReserved(s.currentCombo);

                    return (
                      <div
                        key={s.id}
                        className="flex items-center justify-between p-2.5 rounded-xl bg-neutral-900/80 border border-neutral-800/80 hover:border-neutral-700 text-xs"
                      >
                        <div className="min-w-0 pr-2">
                          <span className="font-semibold text-white block truncate">{label}</span>
                          <span className="text-[10px] text-neutral-500 block truncate">{hint}</span>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {hasConflict && (
                            <span title={ShortcutManager.isBrowserReserved(s.currentCombo) ? t.settings.shortcutBrowserReserved : t.settings.shortcutConflict} className="text-amber-400">
                              <AlertCircle className="w-3.5 h-3.5" />
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => setRecordingActionId(isRecording ? null : s.id)}
                            className={`px-3 py-1 rounded-lg font-mono text-xs font-bold transition shadow-sm ${
                              isRecording
                                ? 'bg-indigo-600 text-white animate-pulse ring-2 ring-indigo-400'
                                : 'bg-neutral-800 hover:bg-neutral-700 text-neutral-200 border border-neutral-700'
                            }`}
                          >
                            {isRecording ? recordPreview : shortcutMgr.getDisplayLabel(s.currentCombo) || t.settings.shortcutNotSet}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Category 6: Panels & Navigation & Voice */}
              <div className={navShortcuts.length + voiceShortcuts.length ? 'flex flex-col gap-2 pt-2' : 'hidden'}>
                <span className="text-[11px] font-bold text-indigo-400 uppercase tracking-wider">
                  {t.settings.shortcutCatViewVoice}
                </span>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {[...navShortcuts, ...voiceShortcuts].map((s) => {
                    const isRecording = recordingActionId === s.id;
                    const hasConflict = (comboCounts.get(s.currentCombo) || 0) > 1 || ShortcutManager.isBrowserReserved(s.currentCombo);
                    const { label, hint } = navigationShortcutText(s);

                    return (
                      <div
                        key={s.id}
                        className="flex items-center justify-between p-2.5 rounded-xl bg-neutral-900/80 border border-neutral-800/80 hover:border-neutral-700 text-xs"
                      >
                        <div className="min-w-0 pr-2">
                          <span className="font-semibold text-white block truncate">{label}</span>
                          <span className="text-[10px] text-neutral-500 block truncate">{hint}</span>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {hasConflict && (
                            <span title={ShortcutManager.isBrowserReserved(s.currentCombo) ? t.settings.shortcutBrowserReserved : t.settings.shortcutConflict} className="text-amber-400">
                              <AlertCircle className="w-3.5 h-3.5" />
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => setRecordingActionId(isRecording ? null : s.id)}
                            className={`px-3 py-1 rounded-lg font-mono text-xs font-bold transition shadow-sm ${
                              isRecording
                                ? 'bg-indigo-600 text-white animate-pulse ring-2 ring-indigo-400'
                                : 'bg-neutral-800 hover:bg-neutral-700 text-neutral-200 border border-neutral-700'
                            }`}
                          >
                            {isRecording ? recordPreview : shortcutMgr.getDisplayLabel(s.currentCombo) || t.settings.shortcutNotSet}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Category 7: Plugin Commands & Panels */}
              <div className={pluginShortcuts.length ? 'flex flex-col gap-2 pt-2' : 'hidden'} data-shortcut-category="plugins">
                <span className="flex items-center gap-1.5 text-[11px] font-bold text-cyan-300 uppercase tracking-wider">
                  <Puzzle className="h-3.5 w-3.5" aria-hidden />
                  {t.settings.shortcutCatPlugins}
                </span>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {pluginShortcuts.map((s) => {
                    const isRecording = recordingActionId === s.id;
                    const hasConflict = Boolean(s.currentCombo) && ((comboCounts.get(s.currentCombo) || 0) > 1 || ShortcutManager.isBrowserReserved(s.currentCombo));

                    return (
                      <div
                        key={s.id}
                        data-shortcut-id={s.id}
                        className="flex items-center justify-between p-2.5 rounded-xl bg-neutral-900/80 border border-neutral-800/80 hover:border-neutral-700 text-xs"
                      >
                        <div className="min-w-0 pr-2">
                          <span className="font-semibold text-white block truncate">{s.name}</span>
                          <span className="text-[10px] text-neutral-500 block truncate">{s.description}</span>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {hasConflict && (
                            <span title={ShortcutManager.isBrowserReserved(s.currentCombo) ? t.settings.shortcutBrowserReserved : t.settings.shortcutConflict} className="text-amber-400">
                              <AlertCircle className="w-3.5 h-3.5" />
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => setRecordingActionId(isRecording ? null : s.id)}
                            className={`px-3 py-1 rounded-lg font-mono text-xs font-bold transition shadow-sm ${
                              isRecording
                                ? 'bg-indigo-600 text-white animate-pulse ring-2 ring-indigo-400'
                                : 'bg-neutral-800 hover:bg-neutral-700 text-neutral-200 border border-neutral-700'
                            }`}
                          >
                            {isRecording ? recordPreview : shortcutMgr.getDisplayLabel(s.currentCombo) || t.settings.shortcutNotSet}
                          </button>
                          {s.currentCombo && !isRecording && (
                            <button
                              type="button"
                              onClick={() => shortcutMgr.setShortcut(s.id, '')}
                              title={t.settings.shortcutClear}
                              aria-label={t.settings.shortcutClear}
                              className="atelier-icon-btn h-6 w-6"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {activeTab === 'general' && (
            <div className="flex flex-col gap-5">
              <div data-settings-section="ui-scale" className="flex flex-col gap-5">
                <UiScaleControl />
                <UiFontScaleControl />
              </div>

              {/* Theme */}
              <div data-settings-section="theme" className="flex flex-col gap-2.5">
                <span className="text-xs font-bold text-neutral-300 uppercase tracking-wider flex items-center gap-1.5">
                  <Moon className="w-3.5 h-3.5 text-indigo-400" />
                  {t.settings.themeColor}
                </span>
                <ThemePicker />
              </div>

              <div data-settings-section="motion">
                <MotionModeControl />
              </div>

              {/* Language */}
              <div data-settings-section="language" className="flex flex-col gap-2.5">
                <span className="text-xs font-bold text-neutral-300 uppercase tracking-wider flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5 text-indigo-400" />
                  {t.settings.language}
                </span>

                <div className="grid grid-cols-1 gap-2 min-[400px]:grid-cols-2">
                  <button
                    type="button"
                    data-testid="language-option-auto"
                    aria-pressed={languagePreference === 'auto'}
                    onClick={() => setLanguagePreference('auto')}
                    className={`col-span-full flex items-center justify-between gap-2 p-3 text-left rounded-xl border text-xs font-medium transition ${
                      languagePreference === 'auto'
                        ? 'bg-indigo-600/20 border-indigo-500 text-white'
                        : 'bg-neutral-900/60 border-neutral-800 text-neutral-400 hover:text-white hover:border-neutral-700'
                    }`}
                  >
                    <span>
                      {t.settings.languageAuto}
                      <span className="block mt-1 font-normal">{t.settings.languageAutoCurrent.replace('{lang}', systemLanguageName)}</span>
                    </span>
                    {languagePreference === 'auto' && <Check className="h-4 w-4 shrink-0 text-indigo-400" />}
                  </button>
                  {languages.map((l) => (
                    <button
                      key={l.code}
                      type="button"
                      aria-pressed={languagePreference === l.code}
                      onClick={() => setLanguage(l.code)}
                        className={`flex items-center justify-between gap-2 p-3 text-left rounded-xl border text-xs font-medium transition ${
                        languagePreference === l.code
                          ? 'bg-indigo-600/20 border-indigo-500 text-white'
                          : 'bg-neutral-900/60 border-neutral-800 text-neutral-400 hover:text-white hover:border-neutral-700'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <span>{l.flag}</span>
                        <span>{l.name}</span>
                      </span>
                      {languagePreference === l.code && <Check className="h-4 w-4 shrink-0 text-indigo-400" />}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {activeTab === 'workspace' && (
            <div className="flex flex-col gap-5">
              {/* Panels (same switches as the 視窗 menu) */}
              <div data-settings-section="panels" className="flex flex-col gap-2.5">
                <span className="text-xs font-bold text-neutral-300 uppercase tracking-wider flex items-center gap-1.5">
                  <Sliders className="w-3.5 h-3.5 text-indigo-400" />
                  {t.settings.panelsTitle}
                </span>
                {PANEL_GROUPS.map(group => (
                  <details key={group.id} open className="rounded-lg border border-neutral-800 p-2">
                    <summary className="cursor-pointer text-xs font-medium text-neutral-200">{t.panelGroups[group.id]}</summary>
                    <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {group.panels.map((id) => (
                        <label key={id} className="flex items-center justify-between gap-2 rounded-lg border border-neutral-800 bg-neutral-900/60 px-3 py-2 text-xs text-neutral-200">
                          <span>{getPanelDisplayTitle(id, t)}</span>
                          <input type="checkbox" data-panel-toggle={id} checked={dockLayout.panels[id].visible} onChange={() => dockActions.toggle(id)} />
                        </label>
                      ))}
                    </div>
                  </details>
                ))}
                <button type="button" onClick={() => dockActions.reset()} className="self-start rounded-lg border border-neutral-700 px-3 py-1.5 text-xs text-neutral-300 hover:bg-neutral-800">
                  {t.settings.resetLayout}
                </button>
              </div>

              {/* Canvas Cursor */}
              <div data-settings-section="canvas-cursor" className="flex flex-col gap-2.5">
                <span className="text-xs font-bold text-neutral-300 uppercase tracking-wider flex items-center gap-1.5">
                  <Crosshair className="w-3.5 h-3.5 text-indigo-400" />
                  {t.settings.canvasCursorTitle}
                </span>
                <label className="flex items-start justify-between gap-3 rounded-xl border border-neutral-800 bg-neutral-900/60 px-3 py-2.5 text-xs text-neutral-200 cursor-pointer">
                  <span className="flex flex-col gap-0.5">
                    <span className="font-medium text-white">{t.settings.showBrushCrosshair}</span>
                    <span className="text-[11px] text-neutral-400">{t.settings.showBrushCrosshairDesc}</span>
                  </span>
                  <input
                    type="checkbox"
                    data-setting="show-brush-crosshair"
                    checked={showBrushCrosshair}
                    onChange={(e) => setShowBrushCrosshair(e.target.checked)}
                    className="mt-0.5 shrink-0"
                  />
                </label>
                <div className="flex flex-col gap-1.5 rounded-xl border border-neutral-800 bg-neutral-900/60 px-3 py-2.5 text-xs text-neutral-200">
                  <span className="font-medium text-white">{t.settings.canvasCursorStyle}</span>
                  <span className="text-[11px] text-neutral-400">{t.settings.canvasCursorStyleDesc}</span>
                  <div role="radiogroup" aria-label={t.settings.canvasCursorStyle} className="flex overflow-hidden rounded-lg border border-neutral-700/70">
                    {CANVAS_CURSOR_STYLES.map((style) => (
                      <button key={style} type="button" role="radio" aria-checked={canvasCursorStyle === style} data-setting={`canvas-cursor-${style}`}
                        onClick={() => setCanvasCursorStyle(style)}
                        className={`flex h-7 flex-1 items-center justify-center text-[11px] font-bold transition-colors ${canvasCursorStyle === style ? 'bg-indigo-600/80 text-white' : 'text-neutral-300 hover:bg-neutral-800'}`}>
                        {t.settings.canvasCursorStyles[style]}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div data-settings-section="desktop-popup-palette" className="flex flex-col gap-2.5">
                <h3 className="flex items-center gap-1.5 text-xs font-bold text-neutral-300">
                  <Palette className="h-3.5 w-3.5 text-indigo-400" aria-hidden />
                  {settings.popupPaletteTitle}
                </h3>
                <div className="flex flex-col gap-2.5 rounded-xl border border-neutral-800 bg-neutral-900/60 px-3 py-2.5 text-xs text-neutral-200">
                  <label className="flex cursor-pointer items-start justify-between gap-3">
                    <span className="flex flex-col gap-0.5">
                      <span className="font-medium text-white">{settings.popupPaletteEnabled}</span>
                      <span className="text-[11px] text-neutral-400">{settings.popupPaletteEnabledDesc}</span>
                    </span>
                    <input
                      type="checkbox"
                      data-setting="desktop-popup-palette-enabled"
                      checked={popupPaletteEnabled}
                      onChange={(event) => setDesktopPopupPaletteEnabled(event.target.checked)}
                      className="mt-0.5 shrink-0"
                    />
                  </label>
                  <label className="flex flex-wrap items-center justify-between gap-2 border-t border-neutral-800 pt-2.5">
                    <span>{settings.popupPaletteTriggerLabel}</span>
                    <select
                      data-setting="desktop-popup-palette-trigger"
                      disabled={!popupPaletteEnabled}
                      value={popupPaletteTrigger}
                      onChange={(event) => setDesktopPopupPaletteTrigger(event.target.value as DesktopPopupPaletteTrigger)}
                      className="atelier-field rounded-md px-2 py-1.5 disabled:opacity-50"
                    >
                      <option value="right-click">{settings.popupPaletteTriggerRightClick}</option>
                      <option value="pen-side-button">{settings.popupPaletteTriggerPenSide}</option>
                      <option value="shortcut-only">{settings.popupPaletteTriggerShortcutOnly}</option>
                    </select>
                  </label>
                  <p className="text-[11px] text-neutral-400">
                    {settings.popupPaletteShortcutHint.replace('{shortcut}',
                      shortcutMgr.getDisplayLabel(shortcutMgr.getComboForAction('action_studio_popup_palette')) || settings.shortcutNotSet)}
                  </p>
                </div>
              </div>
              <section data-settings-section="workspace-tool-popover">{popoverCard}</section>
            </div>
          )}

          {activeTab === 'drawing' && (
            <div className="flex flex-col gap-5">
              <div data-settings-section="quickshape" className="flex flex-col gap-2.5">
                <h3 className="text-xs font-bold text-neutral-300">{settings.quickShapeTitle}</h3>
                <div className="flex flex-col gap-2.5 rounded-xl border border-neutral-800 bg-neutral-900/60 px-3 py-2.5 text-xs text-neutral-200">
                  <label className="flex cursor-pointer items-start justify-between gap-3">
                    <span className="flex flex-col gap-0.5">
                      <span className="font-medium text-white">{settings.quickShapeEnabled}</span>
                      <span className="text-[11px] text-neutral-400">{settings.quickShapeEnabledDesc}</span>
                    </span>
                    <input
                      type="checkbox"
                      data-testid="quickshape-enabled-toggle"
                      checked={quickShapeEnabled}
                      onChange={(event) => setQuickShapeEnabled(event.target.checked)}
                      className="mt-0.5 shrink-0"
                    />
                  </label>
                  <label className="flex flex-col gap-1 border-t border-neutral-800 pt-2.5">
                    <span className="flex items-center justify-between gap-2">
                      <span>{settings.quickShapeDelayLabel}</span>
                      <span className="tabular-nums">{quickShapeDelayMs} ms</span>
                    </span>
                    <input
                      type="range"
                      data-testid="quickshape-delay-input"
                      min={QUICK_SHAPE_MIN_DELAY_MS}
                      max={QUICK_SHAPE_MAX_DELAY_MS}
                      step={10}
                      value={quickShapeDelayMs}
                      disabled={!quickShapeEnabled}
                      onChange={(event) => setQuickShapeDelayMs(event.target.valueAsNumber)}
                      className="w-full accent-indigo-400 disabled:opacity-50"
                    />
                    <span className="text-[11px] text-neutral-400">{settings.quickShapeDelayDesc}</span>
                  </label>
                  <label className="flex flex-col gap-1 border-t border-neutral-800 pt-2.5">
                    <span className="flex items-center justify-between gap-2">
                      <span>{settings.quickShapeSensitivity}</span>
                      <span className="tabular-nums">{quickShapeOptions.sensitivity}</span>
                    </span>
                    <input
                      type="range"
                      data-testid="quickshape-sensitivity-input"
                      min={0}
                      max={100}
                      step={1}
                      value={quickShapeOptions.sensitivity}
                      disabled={!quickShapeEnabled}
                      onChange={(event) => setQuickShapeOptions({ sensitivity: event.target.valueAsNumber })}
                      className="w-full accent-indigo-400 disabled:opacity-50"
                    />
                    <span className="text-[11px] text-neutral-400">{settings.quickShapeSensitivityDesc}</span>
                  </label>
                  <div className="flex flex-col gap-1.5 border-t border-neutral-800 pt-2.5">
                    <span>{settings.quickShapeKindsLabel}</span>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-3" data-testid="quickshape-kinds">
                      {QUICK_SHAPE_KINDS.map((kind) => (
                        <label key={kind} className="flex cursor-pointer items-center gap-1.5">
                          <input
                            type="checkbox"
                            data-testid={`quickshape-kind-${kind}`}
                            checked={!quickShapeOptions.disabledKinds.includes(kind)}
                            disabled={!quickShapeEnabled}
                            onChange={(event) => setQuickShapeOptions({
                              disabledKinds: event.target.checked
                                ? quickShapeOptions.disabledKinds.filter((k) => k !== kind)
                                : [...quickShapeOptions.disabledKinds, kind],
                            })}
                          />
                          <span>{t.canvas.quickShapeKinds[kind]}</span>
                        </label>
                      ))}
                    </div>
                    <span className="text-[11px] text-neutral-400">{settings.quickShapeKindsDesc}</span>
                  </div>
                  <label className="flex cursor-pointer items-start justify-between gap-3 border-t border-neutral-800 pt-2.5">
                    <span className="flex flex-col gap-0.5">
                      <span>{settings.quickShapeEditAfterLift}</span>
                      <span className="text-[11px] text-neutral-400">{settings.quickShapeEditAfterLiftDesc}</span>
                    </span>
                    <input
                      type="checkbox"
                      data-testid="quickshape-edit-after-lift"
                      checked={quickShapeOptions.editAfterLift}
                      disabled={!quickShapeEnabled}
                      onChange={(event) => setQuickShapeOptions({ editAfterLift: event.target.checked })}
                      className="mt-0.5 shrink-0"
                    />
                  </label>
                </div>
              </div>

              <div data-settings-section="wheel-rotation" className="flex flex-col gap-2.5">
                <h3 className="flex items-center gap-1.5 text-xs font-bold text-neutral-300">
                  <RotateCcw className="h-3.5 w-3.5 text-indigo-400" aria-hidden />
                  {settings.wheelRotationTitle}
                </h3>
                <div className="flex flex-col gap-3 rounded-xl border border-neutral-800 bg-neutral-900/60 px-3 py-2.5 text-xs text-neutral-200">
                  {([
                    { key: 'shiftStepDeg', label: settings.shiftWheelRotation, presets: [1, 3, 5, 10, 15] },
                    { key: 'ctrlShiftStepDeg', label: settings.ctrlShiftWheelRotation, presets: [0.5, 1, 2, 5] },
                  ] as const).map(({ key, label, presets }) => {
                    const angle = wheelRotation[key];
                    return (
                      <div key={key} className="flex flex-col gap-2">
                        <label className="flex flex-col gap-1.5">
                          <span className="flex items-center justify-between gap-2">
                            <span>{label}</span>
                            <span className="shrink-0 tabular-nums" aria-hidden>{angle}°</span>
                          </span>
                          <input
                            type="range"
                            data-setting={key}
                            {...WHEEL_ROTATION_STEP_LIMITS[key]}
                            value={angle}
                            aria-valuetext={`${angle}°`}
                            onChange={(event) => setWheelRotationSettings({ [key]: event.target.valueAsNumber })}
                            className="w-full accent-indigo-400"
                          />
                        </label>
                        <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
                          {presets.map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              aria-pressed={angle === preset}
                              onClick={() => setWheelRotationSettings({ [key]: preset })}
                              className="rounded-md border border-neutral-700 px-2 py-1 tabular-nums hover:bg-neutral-800 aria-pressed:border-indigo-500 aria-pressed:bg-indigo-500/20 aria-pressed:text-indigo-100"
                            >
                              {preset}°
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                  <button type="button" onClick={resetWheelRotationSettings}
                    className="self-start rounded-md border border-neutral-700 px-2 py-1 hover:bg-neutral-800">
                    {settings.wheelRotationReset}
                  </button>
                </div>
              </div>

              <div data-settings-section="color-wheel">
                <ColorWheelSettingsSection />
              </div>

              <div data-settings-section="colordrop">
                <ColorDropSettingsSection />
              </div>
            </div>
          )}

          {activeTab === 'pressure' && (
            <div className="flex flex-col gap-3">
              <section data-settings-section="tablet-input" className="rounded-xl border border-neutral-800 p-3 text-xs" aria-label={settings.tabletInput}>
                <h4 className="mb-2 font-bold text-white">{settings.tabletInput}</h4>
                {hasNativeTabletModes && (
                  <label className="mb-2 flex items-center justify-between gap-3">
                    <span>{settings.tabletSelected}</span>
                    <select
                      value={tablet.preference}
                      onChange={(e) => setTabletPreference(e.target.value as TabletPreference)}
                      className="rounded-lg border border-neutral-700 bg-neutral-900 px-2 py-1.5 text-white"
                    >
                      <option value="auto">{settings.tabletAuto}</option>
                      <option value="ink">{settings.tabletInk}</option>
                      <option value="wintab">{modeLabel.wintab}</option>
                    </select>
                  </label>
                )}
                <div className="flex items-center justify-between gap-3">
                  <span>{settings.tabletActive}</span>
                  <output data-tablet-mode={tablet.mode} data-tablet-native-source={tablet.nativeSource ?? 'none'}>{modeLabel[tablet.mode]}</output>
                </div>
                <label className="mt-3 pt-2.5 border-t border-neutral-800/80 flex items-start justify-between gap-3 cursor-pointer">
                  <span className="flex flex-col gap-0.5">
                    <span className="font-medium text-neutral-100">{settings.pressureTouchAsStylus}</span>
                    <span className="text-[11px] text-neutral-400">{settings.pressureTouchAsStylusDesc}</span>
                  </span>
                  <input
                    type="checkbox"
                    data-setting="pressure-touch-as-stylus"
                    checked={pressureTouchAsStylus}
                    onChange={(e) => setPressureTouchAsStylus(e.target.checked)}
                    className="mt-0.5 shrink-0"
                  />
                </label>
                {tablet.preference === 'ink' && tablet.mode === 'wintab' && (
                  <p className="mt-2 text-neutral-400">{settings.tabletPending}</p>
                )}
                {hasNativeTabletModes && tablet.preference !== 'ink' && driverMessage &&
                  (tablet.driver !== 'ready' || tablet.preference === 'wintab') && (
                  <p className="mt-2 text-neutral-400" role="status">{driverMessage}</p>
                )}
              </section>
              <div data-settings-section="simulated-pressure">
                <SimulatedPressureSettingsSection />
              </div>

              <div data-settings-section="pressure-test" className="flex flex-col gap-3">
                <PressureCurveEditor curve={pressureCurve} onChange={updatePressureCurve} />
                <div className="rounded-xl border border-neutral-800 bg-neutral-900/60 p-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-neutral-200">{t.settings.globalPressureSmoothing}</span>
                    <span className="font-mono text-[11px] text-indigo-400">{Math.round(globalPressureSmoothing * 100)}%</span>
                  </div>
                  <p className="text-[11px] text-neutral-400">{t.settings.globalPressureSmoothingDesc}</p>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    data-testid="global-pressure-smoothing-slider"
                    value={Math.round(globalPressureSmoothing * 100)}
                    onChange={(e) => updateGlobalPressureSmoothing(Number(e.target.value) / 100)}
                    className="w-full accent-indigo-500 h-1.5 bg-neutral-800 rounded-lg cursor-pointer"
                  />
                </div>
                <div className="flex items-center justify-between">
                  <div>
                    <h4 className="text-xs font-bold text-white flex items-center gap-1.5">
                      <PenTool className="w-3.5 h-3.5 text-indigo-400" />
                      {t.settings.stylusPressure}
                    </h4>
                    <p className="text-[11px] text-neutral-400">
                      {t.settings.stylusTestPrompt}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleClearTestArea}
                    className="text-[11px] text-neutral-400 hover:text-white flex items-center gap-1 px-2 py-1 bg-neutral-800 rounded-lg"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>{t.settings.clearTestArea}</span>
                  </button>
                </div>

                {/* Test Canvas Box */}
                <div className="relative rounded-xl border border-neutral-800 overflow-hidden shadow-inner">
                  <canvas
                    ref={canvasRef}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onLostPointerCapture={handlePointerUp}
                    onPointerCancel={handlePointerUp}
                    className="w-full h-44 touch-none cursor-crosshair block"
                  />

                  {/* Real-time Pressure Meter Overlay */}
                  <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between bg-black/60 backdrop-blur-md px-3 py-1.5 rounded-lg border border-neutral-800 text-[11px] text-neutral-300 font-mono">
                    <span className="flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-indigo-500 animate-pulse" />
                      <span>{t.settings.deviceType.replace('{type}', pressureReading.pointerType)}</span>
                    </span>

                    <div className="flex items-center gap-2">
                      <span data-pressure-raw={pressureReading.raw}>{t.settings.rawPressure} {pressureReading.raw.toFixed(2)}</span>
                      <div className="w-24 h-2 bg-neutral-800 rounded-full overflow-hidden border border-neutral-700">
                        <div
                          className="h-full origin-left bg-gradient-to-r from-indigo-500 to-emerald-400"
                          style={{ transform: `scaleX(${pressureReading.mapped})` }}
                        />
                      </div>
                      <span data-pressure-mapped={pressureReading.mapped} className="text-right font-bold text-indigo-400">
                        {t.settings.mappedPressure} {pressureReading.mapped.toFixed(2)}
                      </span>
                    </div>
                  </div>
                </div>
                {androidInputDiag && (
                  <div
                    data-android-input-diag="true"
                    className="rounded-lg border border-neutral-800 bg-neutral-950/80 px-2.5 py-1.5 text-[10px] font-mono text-neutral-400 break-all"
                  >
                    <span className="text-neutral-300 font-semibold mr-1.5">{settings.androidInputDiagLabel}:</span>
                    <span>{androidInputDiag}</span>
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'touch' && (
            <div className="flex flex-col gap-3">
              <section data-settings-section="touch-gestures" className="rounded-xl border border-neutral-800 p-3 text-xs flex flex-col gap-2.5" aria-label={t.touchGestures.sectionTitle}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h4 className="font-bold text-white flex items-center gap-1.5">
                      <Hand className="w-3.5 h-3.5 text-indigo-400" />
                      {t.touchGestures.sectionTitle}
                    </h4>
                    <p className="text-[11px] text-neutral-400 mt-0.5">{t.touchGestures.sectionDesc}</p>
                  </div>
                  <button
                    type="button"
                    data-setting="touch-gestures-reset"
                    onClick={() => resetTouchGestureSettings()}
                    className="text-[11px] text-neutral-400 hover:text-white flex items-center gap-1 px-2 py-1 bg-neutral-800 rounded-lg shrink-0"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>{t.touchGestures.resetDefaults}</span>
                  </button>
                </div>

                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <span className="flex flex-col gap-0.5">
                    <span className="font-medium text-neutral-100">{t.touchGestures.quickPinchToFit}</span>
                    <span className="text-[11px] text-neutral-400">{t.touchGestures.quickPinchToFitDesc}</span>
                  </span>
                  <input
                    type="checkbox"
                    data-setting="touch-quick-pinch-fit"
                    checked={touchGestures.quickPinchToFit}
                    onChange={(e) => updateTouchGestureSettings({ quickPinchToFit: e.target.checked })}
                    className="mt-0.5 shrink-0"
                  />
                </label>

                <div className="flex flex-col gap-1.5" data-setting-group="touch-tap-actions">
                  <span className="flex flex-col gap-0.5">
                    <span className="font-medium text-neutral-100">{t.touchGestures.tapTitle}</span>
                    <span className="text-[11px] text-neutral-400">{t.touchGestures.tapDesc}</span>
                  </span>
                  {TOUCH_TAP_FINGERS.map((fingers) => (
                    <label key={fingers} className="flex items-center justify-between gap-3">
                      <span className="text-neutral-200">{t.touchGestures.tapFingers[fingers]}</span>
                      <select
                        data-setting={`touch-tap-${fingers}`}
                        value={touchGestures.tapActions[fingers]}
                        onChange={(e) => updateTouchGestureSettings({ tapActions: { ...touchGestures.tapActions, [fingers]: e.target.value as TouchTapAction } })}
                        className="rounded-lg border border-neutral-700 bg-neutral-900 px-2 py-1 text-white"
                      >
                        {TOUCH_TAP_ACTIONS.map((action) => (
                          <option key={action} value={action}>{t.touchGestures.tapActionNames[action]}</option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>

                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <span className="flex flex-col gap-0.5">
                    <span className="font-medium text-neutral-100">{t.touchGestures.rapidUndoRedoHold}</span>
                    <span className="text-[11px] text-neutral-400">{t.touchGestures.rapidUndoRedoHoldDesc}</span>
                  </span>
                  <input
                    type="checkbox"
                    data-setting="touch-rapid-undo-redo"
                    checked={touchGestures.rapidUndoRedoHold}
                    onChange={(e) => updateTouchGestureSettings({ rapidUndoRedoHold: e.target.checked })}
                    className="mt-0.5 shrink-0"
                  />
                </label>

                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <span className="flex flex-col gap-0.5">
                    <span className="font-medium text-neutral-100">{t.touchGestures.threeFingerCopyPaste}</span>
                    <span className="text-[11px] text-neutral-400">{t.touchGestures.threeFingerCopyPasteDesc}</span>
                  </span>
                  <input
                    type="checkbox"
                    data-setting="touch-three-finger-clipboard"
                    checked={touchGestures.threeFingerSwipeCopyPaste}
                    onChange={(e) => updateTouchGestureSettings({ threeFingerSwipeCopyPaste: e.target.checked })}
                    className="mt-0.5 shrink-0"
                  />
                </label>

                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <span className="flex flex-col gap-0.5">
                    <span className="font-medium text-neutral-100">{t.touchGestures.threeFingerScrubClear}</span>
                    <span className="text-[11px] text-neutral-400">{t.touchGestures.threeFingerScrubClearDesc}</span>
                  </span>
                  <input
                    type="checkbox"
                    data-setting="touch-three-finger-scrub-clear"
                    checked={touchGestures.threeFingerScrubClear}
                    onChange={(e) => updateTouchGestureSettings({ threeFingerScrubClear: e.target.checked })}
                    className="mt-0.5 shrink-0"
                  />
                </label>

                <div className="border-t border-neutral-800 pt-2.5 flex flex-col gap-2">
                  <label className="flex items-center justify-between gap-3">
                    <span className="font-medium text-neutral-100">{t.touchGestures.longPressAction}</span>
                    <select
                      data-setting="touch-long-press-action"
                      value={touchGestures.longPressAction}
                      onChange={(e) => updateTouchGestureSettings({ longPressAction: e.target.value as TouchLongPressAction })}
                      className="rounded-lg border border-neutral-700 bg-neutral-900 px-2 py-1 text-white"
                    >
                      <option value="radial">{t.touchGestures.longPressRadial}</option>
                      <option value="eyedropper">{t.touchGestures.longPressEyedropper}</option>
                      <option value="layerPick">{t.touchGestures.longPressLayerPick}</option>
                    </select>
                  </label>

                  <label className="flex items-center justify-between gap-3">
                    <span className="font-medium text-neutral-100">{t.touchGestures.longPressDelay}</span>
                    <div className="flex items-center gap-2">
                      <input
                        type="range"
                        data-setting="touch-long-press-delay"
                        min={MIN_LONG_PRESS_DELAY_MS}
                        max={MAX_LONG_PRESS_DELAY_MS}
                        step={50}
                        value={touchGestures.longPressDelayMs}
                        onChange={(e) => updateTouchGestureSettings({ longPressDelayMs: Number(e.target.value) })}
                        className="w-28 accent-indigo-500"
                      />
                      <span className="w-12 text-right font-mono tabular-nums text-neutral-300">
                        {touchGestures.longPressDelayMs}ms
                      </span>
                    </div>
                  </label>

                  <label className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-medium text-neutral-100">{t.touchGestures.singleFingerMode}</span>
                      <select
                        data-setting="touch-single-finger-mode"
                        value={touchGestures.singleFingerMode}
                        onChange={(e) => updateTouchGestureSettings({ singleFingerMode: e.target.value as TouchSingleFingerMode })}
                        className="rounded-lg border border-neutral-700 bg-neutral-900 px-2 py-1 text-white"
                      >
                        <option value="draw">{t.touchGestures.singleFingerDraw}</option>
                        <option value="pan">{t.touchGestures.singleFingerPan}</option>
                      </select>
                    </div>
                    <span className="text-[11px] text-neutral-400">{t.touchGestures.singleFingerModeDesc}</span>
                  </label>

                  <label className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-medium text-neutral-100">{t.touchGestures.palmRejection}</span>
                      <select
                        data-setting="touch-palm-rejection"
                        value={touchGestures.palmRejectionMode}
                        onChange={(e) => updateTouchGestureSettings({ palmRejectionMode: e.target.value as PalmRejectionMode })}
                        className="min-w-0 max-w-[60%] rounded-lg border border-neutral-700 bg-neutral-900 px-2 py-1 text-white"
                      >
                        <option value="smart">{t.touchGestures.palmRejectionSmart}</option>
                        <option value="stylus-only">{t.touchGestures.palmRejectionStylusOnly}</option>
                        <option value="off">{t.touchGestures.palmRejectionOff}</option>
                      </select>
                    </div>
                    <span className="text-[11px] text-neutral-400">{t.touchGestures.palmRejectionDesc}</span>
                  </label>

                  <label className="flex items-start justify-between gap-3 cursor-pointer">
                    <span className="flex flex-col gap-0.5">
                      <span className="font-medium text-neutral-100">{t.touchGestures.predictedStroke}</span>
                      <span className="text-[11px] text-neutral-400">{t.touchGestures.predictedStrokeDesc}</span>
                    </span>
                    <input
                      type="checkbox"
                      data-setting="predicted-stroke"
                      checked={predictedStroke}
                      onChange={(e) => setPredictedStrokeEnabled(e.target.checked)}
                      className="mt-0.5 shrink-0"
                    />
                  </label>

                  <label className="flex items-start justify-between gap-3 cursor-pointer">
                    <span className="flex flex-col gap-0.5">
                      <span className="font-medium text-neutral-100">{t.simpleMode.setting}</span>
                      <span className="text-[11px] text-neutral-400">{t.simpleMode.settingDesc}</span>
                    </span>
                    <input
                      type="checkbox"
                      data-setting="touch-simple-mode"
                      checked={simpleModePref}
                      onChange={(e) => setSimpleMode(e.target.checked)}
                      className="mt-0.5 shrink-0"
                    />
                  </label>

                  <label className="flex items-start justify-between gap-3 cursor-pointer">
                    <span className="flex flex-col gap-0.5">
                      <span className="font-medium text-neutral-100">{t.simpleMode.handFlip}</span>
                      <span className="text-[11px] text-neutral-400">{t.simpleMode.handFlipDesc}</span>
                    </span>
                    <input
                      type="checkbox"
                      data-setting="touch-slider-flip"
                      checked={sliderSideFlip}
                      onChange={(e) => setSliderSideFlip(e.target.checked)}
                      className="mt-0.5 shrink-0"
                    />
                  </label>
                </div>
              </section>
              <section data-settings-section="tool-popover">{popoverCard}</section>
              <div data-settings-section="touch-tool-strip"><TouchToolStripSection /></div>
            </div>
          )}

          {activeTab === 'cloud-sync' && (
            <div data-settings-section="cloud-sync" className="min-w-0">
              <CloudSyncPanel variant="settings" />
            </div>
          )}

          {activeTab === 'backup' && (
            <div className="flex flex-col gap-5">
              {/* Auto-Save & Recovery Backup */}
              <div data-settings-section="autosave" className="flex flex-col gap-2.5">
                <h3 className="flex items-center gap-1.5 text-xs font-bold text-neutral-300 uppercase tracking-wider">
                  <HardDrive className="h-3.5 w-3.5 text-indigo-400" aria-hidden />
                  {settings.autosaveTitle}
                </h3>
                <div className="flex flex-col gap-3 rounded-xl border border-neutral-800 bg-neutral-900/60 px-3 py-2.5 text-xs text-neutral-200">
                  <label className="flex cursor-pointer items-start justify-between gap-3">
                    <span className="flex flex-col gap-0.5">
                      <span className="font-medium text-white">{settings.autosaveEnabled}</span>
                      <span className="text-[11px] text-neutral-400">{settings.autosaveEnabledDesc}</span>
                    </span>
                    <input
                      type="checkbox"
                      data-setting="autosave-enabled"
                      checked={autoSave.enabled}
                      onChange={(event) => setAutoSaveSettings({ enabled: event.target.checked })}
                      className="mt-0.5 shrink-0"
                    />
                  </label>

                  <label className="flex cursor-pointer items-start justify-between gap-3 border-t border-neutral-800 pt-2.5">
                    <span className="flex flex-col gap-0.5">
                      <span className="font-medium text-white">{settings.projectHistoryInFile}</span>
                      <span className="text-[11px] text-neutral-400">{settings.projectHistoryInFileDesc}</span>
                    </span>
                    <input
                      type="checkbox"
                      data-setting="project-history-in-file"
                      checked={projectHistoryInFile}
                      onChange={(event) => setProjectHistoryInFile(event.target.checked)}
                      className="mt-0.5 shrink-0"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-3">
                    <span>{settings.projectHistoryResolution}</span>
                    <select
                      data-setting="project-history-resolution"
                      disabled={!projectHistoryInFile}
                      value={projectHistoryResolution}
                      onChange={(event) => setProjectHistoryResolution(event.target.value as '1080p' | '2k' | '4k')}
                      className="atelier-field h-7 px-1.5 text-xs disabled:opacity-50"
                    >
                      <option value="1080p">1080p</option>
                      <option value="2k">2K</option>
                      <option value="4k">4K</option>
                    </select>
                  </label>

                  <div className="flex flex-col gap-2 border-t border-neutral-800 pt-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>{settings.autosaveIntervalLabel}</span>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="number"
                          data-setting="autosave-interval"
                          min={AUTOSAVE_MIN_MINUTES}
                          max={AUTOSAVE_MAX_MINUTES}
                          step={1}
                          disabled={!autoSave.enabled}
                          value={autoSave.intervalMinutes}
                          onChange={(event) => {
                            const val = event.target.valueAsNumber;
                            if (Number.isFinite(val)) setAutoSaveSettings({ intervalMinutes: val });
                          }}
                          className="atelier-field w-20 rounded-md px-2 py-1 text-right tabular-nums disabled:opacity-50"
                        />
                        <span className="text-neutral-400">{settings.autosaveIntervalUnit}</span>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {AUTOSAVE_PRESET_MINUTES.map((mins) => (
                        <button
                          key={mins}
                          type="button"
                          disabled={!autoSave.enabled}
                          aria-pressed={autoSave.intervalMinutes === mins}
                          onClick={() => setAutoSaveSettings({ intervalMinutes: mins })}
                          className="rounded-md border border-neutral-700 px-2 py-1 text-[11px] tabular-nums hover:bg-neutral-800 disabled:opacity-50 aria-pressed:border-indigo-500 aria-pressed:bg-indigo-500/20 aria-pressed:text-indigo-100"
                        >
                          {mins} {settings.autosaveIntervalUnit}
                        </button>
                      ))}
                    </div>
                    {desktopAutosave && <p className="text-[10px] leading-snug text-neutral-500" data-testid="autosave-project-note">{t.shots.autosaveNote}</p>}
                  </div>

                  <div className="flex flex-col gap-2 border-t border-neutral-800 pt-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span>{settings.autosaveDirLabel}</span>
                      {!autoSave.directory && desktopAutosave && (
                        <span className="rounded bg-neutral-800 px-1.5 py-0.5 text-[10px] text-indigo-300">
                          {settings.autosaveDirDefaultTag}
                        </span>
                      )}
                    </div>
                    {desktopAutosave ? (
                      <>
                        <div
                          data-setting="autosave-directory"
                          className="break-all rounded-lg border border-neutral-800 bg-neutral-950/70 px-2.5 py-1.5 font-mono text-[11px] text-indigo-200 select-text"
                        >
                          {autoSave.directory || defaultAutoSaveDir || '…'}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            data-testid="autosave-pick-dir"
                            onClick={async () => {
                              const picked = await desktopAutosave.pickDir(autoSave.directory || defaultAutoSaveDir);
                              if (!picked?.canceled && picked?.dirPath) {
                                setAutoSaveSettings({ directory: picked.dirPath });
                              }
                            }}
                            className="inline-flex items-center gap-1.5 rounded-md border border-neutral-700 px-2.5 py-1 text-[11px] text-neutral-200 hover:bg-neutral-800"
                          >
                            <FolderOpen className="h-3.5 w-3.5 text-indigo-400" />
                            {settings.autosaveDirPick}
                          </button>
                          <button
                            type="button"
                            data-testid="autosave-open-dir"
                            onClick={() => void desktopAutosave.openDir(autoSave.directory || undefined)}
                            className="rounded-md border border-neutral-700 px-2.5 py-1 text-[11px] text-neutral-300 hover:bg-neutral-800"
                          >
                            {settings.autosaveDirOpen}
                          </button>
                          <button
                            type="button"
                            data-testid="autosave-restore-open"
                            title={t.studioPlus.restoreSubtitle}
                            onClick={() => window.dispatchEvent(new Event('atelier:open-autosave-restore'))}
                            className="rounded-md border border-indigo-500/60 px-2.5 py-1 text-[11px] text-indigo-200 hover:bg-indigo-500/15"
                          >
                            {t.studioPlus.restoreTitle}
                          </button>
                          {autoSave.directory && (
                            <button
                              type="button"
                              data-testid="autosave-reset-dir"
                              onClick={() => setAutoSaveSettings({ directory: '' })}
                              className="rounded-md border border-neutral-700 px-2.5 py-1 text-[11px] text-neutral-300 hover:bg-neutral-800"
                            >
                              {settings.autosaveDirReset}
                            </button>
                          )}
                        </div>
                      </>
                    ) : (
                      <p className="text-[11px] text-neutral-400">{settings.autosaveWebNote}</p>
                    )}
                  </div>
                </div>
              </div>

              {/* Phase 4.2: Software Updates (GitHub Releases) */}
              <div data-settings-section="software-updates" className="flex flex-col gap-2.5">
                <span className="text-xs font-bold text-neutral-300 uppercase tracking-wider flex items-center gap-1.5">
                  <Download className="w-3.5 h-3.5 text-indigo-400" />
                  {isFixedWebApp() ? t.webApp.settingsTitle : t.updateNotice.settingsTitle}
                </span>
                {isFixedWebApp() ? <WebAppSettings version={currentAppVersion} /> : (
                <div className="rounded-xl border border-neutral-800 bg-neutral-900/60 p-3 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-neutral-300">
                      {t.updateNotice.currentVersion.replace('{version}', `v${currentAppVersion}`)}
                    </span>
                    <button
                      type="button"
                      data-testid="settings-check-update-btn"
                      disabled={updateChecking}
                      onClick={() => void handleManualUpdateCheck()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${updateChecking ? 'animate-spin' : ''}`} />
                      <span>{updateChecking ? t.updateNotice.checking : t.updateNotice.checkNow}</span>
                    </button>
                  </div>

                  <label className="flex cursor-pointer items-center justify-between gap-2 text-neutral-200">
                    <span>{t.updateNotice.autoCheckToggle}</span>
                    <input
                      type="checkbox"
                      data-testid="settings-auto-update-toggle"
                      checked={autoUpdateEnabled}
                      onChange={(e) => {
                        const next = e.target.checked;
                        setAutoUpdateEnabled(next);
                        setAutoUpdateCheckEnabled(next);
                      }}
                    />
                  </label>

                  {manualUpdateResult && (
                    <div
                      data-testid="settings-update-status"
                      className={`rounded-lg border px-2.5 py-2 text-[11px] ${
                        manualUpdateResult.status === 'update-available'
                          ? 'border-indigo-500/40 bg-indigo-500/15 text-indigo-100'
                          : manualUpdateResult.status === 'up-to-date'
                            ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                            : 'border-rose-500/35 bg-rose-500/10 text-rose-200'
                      }`}
                    >
                      {manualUpdateResult.status === 'update-available' && manualUpdateResult.release ? (
                        <div className="flex items-center justify-between gap-2">
                          <span>
                            {t.updateNotice.updateFoundInline.replace('{version}', `v${manualUpdateResult.latestVersion}`)}
                          </span>
                          <a
                            href={manualUpdateResult.recommendedAsset?.downloadUrl ?? manualUpdateResult.release.releaseUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-semibold text-indigo-300 hover:text-white underline"
                          >
                            <span>{t.updateNotice.downloadNow}</span>
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        </div>
                      ) : manualUpdateResult.status === 'up-to-date' ? (
                        <span>{t.updateNotice.upToDate}</span>
                      ) : (
                        <span>{t.updateNotice.checkFailed}</span>
                      )}
                    </div>
                  )}
                </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'performance' && (() => {
            const tierLabel = deviceProfile.memoryTier === 'constrained'
              ? settings.perfTierConstrained
              : deviceProfile.memoryTier === 'tablet'
                ? settings.perfTierTablet
                : settings.perfTierDesktop;
            const vramPct = memoryTelemetry.gpuVramBudgetBytes > 0
              ? Math.min(100, Math.round((memoryTelemetry.gpuVramBytes / memoryTelemetry.gpuVramBudgetBytes) * 100))
              : 0;
            const undoPct = memoryTelemetry.undoBudgetBytes > 0
              ? Math.min(100, Math.round((memoryTelemetry.undoBytes / memoryTelemetry.undoBudgetBytes) * 100))
              : 0;
            const storagePct = memoryTelemetry.storageQuotaBytes && memoryTelemetry.storageUsageBytes !== null
              ? Math.min(100, Math.round((memoryTelemetry.storageUsageBytes / memoryTelemetry.storageQuotaBytes) * 100))
              : 0;
            return (
              <div className="flex flex-col gap-4" data-testid="settings-performance-tab">
                {/* Live Resource Monitor */}
                <section data-settings-section="resource-monitor" className="rounded-xl border border-neutral-800 bg-neutral-900/60 p-3.5 text-xs">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="flex items-center gap-1.5 font-bold text-white">
                        <Activity className="h-4 w-4 text-indigo-400" />
                        {settings.perfMonitorTitle}
                      </h4>
                      <p className="mt-0.5 text-[11px] text-neutral-400">{settings.perfMonitorDesc}</p>
                    </div>
                    <button
                      type="button"
                      data-testid="perf-trim-memory-btn"
                      onClick={() => {
                        dispatchMemoryPressure({ level: 'moderate', ratio: 0.5, source: 'settings-manual' });
                        setMemoryTrimNotice(true);
                        window.setTimeout(() => setMemoryTrimNotice(false), 3000);
                      }}
                      className="rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3 py-1.5 text-[11px] font-medium text-indigo-200 transition hover:bg-indigo-500/25"
                    >
                      {settings.perfTrimMemoryBtn}
                    </button>
                  </div>
                  {memoryTrimNotice && (
                    <p role="status" className="mb-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-300">
                      {settings.perfTrimMemoryDone}
                    </p>
                  )}
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div className="rounded-lg border border-neutral-800 bg-neutral-950/70 p-2.5" data-testid="perf-card-vram">
                      <div className="flex items-center justify-between text-[11px] text-neutral-400">
                        <span className="inline-flex items-center gap-1"><Cpu className="h-3.5 w-3.5 text-indigo-400" />{settings.perfVramLabel}</span>
                        <span className="font-mono tabular-nums">{vramPct}%</span>
                      </div>
                      <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-white">
                        {formatMegabytes(memoryTelemetry.gpuVramBytes)}
                        {memoryTelemetry.gpuVramBudgetBytes > 0 ? ` / ${formatMegabytes(memoryTelemetry.gpuVramBudgetBytes)}` : ''}
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-neutral-800">
                        <div className={`h-full transition-all ${vramPct >= 85 ? 'bg-amber-400' : 'bg-indigo-500'}`} style={{ width: `${vramPct}%` }} />
                      </div>
                      <p className="mt-1.5 text-[10px] text-neutral-400">
                        {settings.perfTilesDetail
                          .replace('{active}', String(memoryTelemetry.gpuActiveTiles))
                          .replace('{budget}', String(memoryTelemetry.gpuBudgetTiles))
                          .replace('{cold}', String(memoryTelemetry.gpuColdTiles))}
                      </p>
                    </div>

                    <div className="rounded-lg border border-neutral-800 bg-neutral-950/70 p-2.5" data-testid="perf-card-undo">
                      <div className="flex items-center justify-between text-[11px] text-neutral-400">
                        <span className="inline-flex items-center gap-1"><History className="h-3.5 w-3.5 text-emerald-400" />{settings.perfUndoLabel}</span>
                        <span className="font-mono tabular-nums">{undoPct}%</span>
                      </div>
                      <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-white">
                        {formatMegabytes(memoryTelemetry.undoBytes)} / {formatMegabytes(memoryTelemetry.undoBudgetBytes)}
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-neutral-800">
                        <div className={`h-full transition-all ${undoPct >= 85 ? 'bg-amber-400' : 'bg-emerald-500'}`} style={{ width: `${undoPct}%` }} />
                      </div>
                      <p className="mt-1.5 text-[10px] text-neutral-400">
                        {settings.perfStepsDetail
                          .replace('{undo}', String(memoryTelemetry.undoSteps))
                          .replace('{redo}', String(memoryTelemetry.redoSteps))}
                      </p>
                    </div>

                    <div className="rounded-lg border border-neutral-800 bg-neutral-950/70 p-2.5" data-testid="perf-card-storage">
                      <div className="flex items-center justify-between text-[11px] text-neutral-400">
                        <span className="inline-flex items-center gap-1"><HardDrive className="h-3.5 w-3.5 text-sky-400" />{settings.perfStorageLabel}</span>
                        <span className="font-mono tabular-nums">{memoryTelemetry.storageQuotaBytes ? `${storagePct}%` : '—'}</span>
                      </div>
                      <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-white">
                        {memoryTelemetry.storageUsageBytes !== null && memoryTelemetry.storageQuotaBytes !== null
                          ? `${formatMegabytes(memoryTelemetry.storageUsageBytes)} / ${formatMegabytes(memoryTelemetry.storageQuotaBytes)}`
                          : '—'}
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-neutral-800">
                        <div className={`h-full transition-all ${memoryTelemetry.storageLowSpace ? 'bg-rose-500' : 'bg-sky-500'}`} style={{ width: `${storagePct}%` }} />
                      </div>
                      <p className={`mt-1.5 text-[10px] ${memoryTelemetry.storageLowSpace ? 'text-rose-300' : 'text-neutral-400'}`}>
                        {memoryTelemetry.storageLowSpace
                          ? settings.perfStorageLow
                          : memoryTelemetry.storageQuotaBytes === null
                            ? settings.perfStorageUnavailable
                            : settings.perfStorageFree.replace(
                                '{size}',
                                formatMegabytes(Math.max(0, memoryTelemetry.storageQuotaBytes - (memoryTelemetry.storageUsageBytes ?? 0))),
                              )}
                      </p>
                    </div>
                  </div>
                </section>

                {/* Undo Byte Budget */}
                <section data-settings-section="undo-memory" className="flex flex-col gap-3 rounded-xl border border-neutral-800 bg-neutral-900/60 p-3.5 text-xs">
                  <div>
                    <h4 className="font-bold text-white">{settings.perfUndoBudgetTitle}</h4>
                    <p className="mt-0.5 text-[11px] text-neutral-400">{settings.perfUndoBudgetDesc}</p>
                  </div>

                  <label className="flex cursor-pointer items-start justify-between gap-3 rounded-lg border border-neutral-800 bg-neutral-950/50 px-3 py-2">
                    <span className="flex flex-col gap-0.5">
                      <span className="font-medium text-neutral-100">{settings.perfUndoBudgetAuto}</span>
                      <span className="text-[11px] text-neutral-400">
                        {settings.perfUndoBudgetAutoDesc
                          .replace('{tier}', tierLabel)
                          .replace('{size}', formatMegabytes(autoUndoBudgetBytes))}
                      </span>
                    </span>
                    <input
                      type="checkbox"
                      data-testid="perf-undo-budget-auto"
                      checked={perfSettings.undoMemoryBudgetMode === 'auto'}
                      onChange={(e) => setPerformanceSettings({ undoMemoryBudgetMode: e.target.checked ? 'auto' : 'custom' })}
                    />
                  </label>

                  <div className={`flex flex-col gap-2.5 ${perfSettings.undoMemoryBudgetMode === 'auto' ? 'opacity-50' : ''}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span>{settings.perfUndoBudgetCustomLabel}</span>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="number"
                          data-testid="perf-undo-budget-input"
                          min={UNDO_BUDGET_MIN_MB}
                          max={UNDO_BUDGET_MAX_MB}
                          step={64}
                          disabled={perfSettings.undoMemoryBudgetMode === 'auto'}
                          value={perfSettings.undoMemoryBudgetMb}
                          onChange={(e) => {
                            const val = e.target.valueAsNumber;
                            if (Number.isFinite(val)) setPerformanceSettings({ undoMemoryBudgetMode: 'custom', undoMemoryBudgetMb: val });
                          }}
                          className="atelier-field w-24 rounded-md px-2 py-1 text-right font-mono tabular-nums disabled:opacity-50"
                        />
                        <span className="text-neutral-400">MB</span>
                      </div>
                    </div>
                    <input
                      type="range"
                      min={UNDO_BUDGET_MIN_MB}
                      max={UNDO_BUDGET_MAX_MB}
                      step={64}
                      disabled={perfSettings.undoMemoryBudgetMode === 'auto'}
                      value={perfSettings.undoMemoryBudgetMb}
                      onChange={(e) => setPerformanceSettings({ undoMemoryBudgetMode: 'custom', undoMemoryBudgetMb: e.target.valueAsNumber })}
                      className="w-full accent-indigo-500"
                    />
                    <div className="flex flex-wrap gap-1.5">
                      {UNDO_MEMORY_BUDGET_PRESETS_MB.map((mb) => (
                        <button
                          key={mb}
                          type="button"
                          disabled={perfSettings.undoMemoryBudgetMode === 'auto'}
                          aria-pressed={perfSettings.undoMemoryBudgetMode === 'custom' && perfSettings.undoMemoryBudgetMb === mb}
                          onClick={() => setPerformanceSettings({ undoMemoryBudgetMode: 'custom', undoMemoryBudgetMb: mb })}
                          className="rounded-md border border-neutral-700 px-2.5 py-1 text-[11px] font-mono tabular-nums hover:bg-neutral-800 disabled:opacity-50 aria-pressed:border-indigo-500 aria-pressed:bg-indigo-500/20 aria-pressed:text-indigo-100"
                        >
                          {mb >= 1024 ? `${(mb / 1024).toFixed(mb % 1024 === 0 ? 0 : 1)} GB` : `${mb} MB`}
                        </button>
                      ))}
                    </div>
                  </div>
                </section>

                {/* Optional Canvas Status Bar */}
                <label data-settings-section="performance-status-bar" className="flex cursor-pointer items-start justify-between gap-3 rounded-xl border border-neutral-800 bg-neutral-900/60 p-3.5 text-xs">
                  <span className="flex flex-col gap-0.5">
                    <span className="font-bold text-white">{settings.perfStatusBarToggle}</span>
                    <span className="text-[11px] text-neutral-400">{settings.perfStatusBarDesc}</span>
                  </span>
                  <input
                    type="checkbox"
                    data-testid="perf-status-bar-toggle"
                    checked={perfSettings.showPerformanceStatusBar}
                    onChange={(e) => setPerformanceSettings({ showPerformanceStatusBar: e.target.checked })}
                  />
                </label>

                {/* Phase 2.5: Opt-in Large-Canvas Rapid Navigation Draft Preview (Default OFF) */}
                <label data-settings-section="navigation-preview" className="flex cursor-pointer items-start justify-between gap-3 rounded-xl border border-neutral-800 bg-neutral-900/60 p-3.5 text-xs">
                  <span className="flex flex-col gap-0.5">
                    <span className="font-bold text-white">{settings.perfNavigationDraftToggle}</span>
                    <span className="text-[11px] text-neutral-400">{settings.perfNavigationDraftDesc}</span>
                  </span>
                  <input
                    type="checkbox"
                    data-testid="perf-navigation-draft-toggle"
                    checked={perfSettings.navigationDraftPreview}
                    onChange={(e) => setPerformanceSettings({ navigationDraftPreview: e.target.checked })}
                  />
                </label>

                <label data-settings-section="selection-ants" className="flex cursor-pointer items-start justify-between gap-3 rounded-xl border border-neutral-800 bg-neutral-900/60 p-3.5 text-xs">
                  <span className="flex flex-col gap-0.5">
                    <span className="font-bold text-white">{settings.perfAnimateSelectionAntsToggle}</span>
                    <span className="text-[11px] text-neutral-400">{settings.perfAnimateSelectionAntsDesc}</span>
                  </span>
                  <input
                    type="checkbox"
                    data-testid="perf-selection-ants-toggle"
                    checked={perfSettings.animateSelectionAnts}
                    onChange={(e) => setPerformanceSettings({ animateSelectionAnts: e.target.checked })}
                  />
                </label>

                <section data-settings-section="diagnostics" className="flex flex-col gap-2.5 rounded-xl border border-neutral-800 bg-neutral-900/60 p-3.5 text-xs">
                  <div>
                    <h4 className="font-bold text-white">{settings.diagnosticsTitle}</h4>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-neutral-400">{settings.diagnosticsDesc}</p>
                  </div>
                  <button
                    type="button"
                    data-testid="export-diagnostics"
                    onClick={() => ExportEngine.downloadBlob(
                      new Blob([buildDiagnostics(LUMINA_APP_VERSION)], { type: 'text/plain' }),
                      `lumina-diagnostics-${new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-')}.txt`,
                    )}
                    className="self-start rounded-lg border border-neutral-700 bg-neutral-800 px-3 py-1.5 text-[11px] font-medium text-neutral-100 transition hover:border-indigo-400"
                  >
                    {settings.diagnosticsExport}
                  </button>
                </section>
              </div>
            );
          })()}

          {activeTab === 'onboarding' && (
            <div data-settings-section="onboarding-guide">
              <OnboardingSettingsSection onClose={onClose} />
            </div>
          )}

          {activeTab === 'server' && (
            <div className="flex flex-col gap-3">
              <div data-settings-section="server-url" className="flex flex-col gap-3">
                <div>
                  <h4 className="text-xs font-bold text-white flex items-center gap-1.5">
                    <Server className="w-3.5 h-3.5 text-indigo-400" />
                    {t.settings.serverConfig}
                  </h4>
                  <p className="text-[11px] text-neutral-400">
                    {t.settings.serverRemoteDesc}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    placeholder={t.settings.serverPlaceholder}
                    value={customServerUrl}
                    onChange={(e) => setCustomServerUrl(e.target.value)}
                    className="min-w-0 flex-1 bg-neutral-900 border border-neutral-800 rounded-xl px-3 py-2 text-xs text-neutral-200 outline-none focus:border-indigo-500 font-mono"
                  />
                  <button
                    type="button"
                    onClick={handleSaveServerUrl}
                    className="px-3 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold transition shrink-0"
                  >
                    {isUrlSaved ? <Check className="w-4 h-4" /> : t.settings.save}
                  </button>
                </div>
              </div>

              {/* Fixed Web Portal URL (for Cloudflare / HTTPS tunnel auto-login without re-entering credentials) */}
              <div data-settings-section="web-portal" className="mt-2 pt-3 border-t border-neutral-800 flex flex-col gap-2">
                <div>
                  <h4 className="text-xs font-bold text-indigo-200 flex items-center gap-1.5">
                    <Globe className="w-3.5 h-3.5 text-indigo-400" />
                    {t.settings.webPortalLabel}
                  </h4>
                  <p className="text-[11px] text-neutral-400 leading-relaxed mt-0.5">
                    {t.settings.webPortalDesc}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    placeholder={t.settings.webPortalPlaceholder}
                    value={webPortalUrl}
                    onChange={(e) => setWebPortalUrlInput(e.target.value)}
                    className="min-w-0 flex-1 bg-neutral-900 border border-neutral-800 rounded-xl px-3 py-2 text-xs text-neutral-200 outline-none focus:border-indigo-500 font-mono"
                  />
                  {webPortalUrl !== DEFAULT_WEB_PORTAL_URL && (
                    <button
                      type="button"
                      onClick={handleResetWebPortalUrl}
                      className="px-2.5 py-2 bg-neutral-800 hover:bg-neutral-700 text-neutral-200 rounded-xl text-[11px] font-medium transition shrink-0"
                    >
                      {t.settings.webPortalResetDefault}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleSaveWebPortalUrl}
                    className="px-3 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold transition shrink-0"
                  >
                    {isPortalSaved ? <Check className="w-4 h-4" /> : t.settings.save}
                  </button>
                </div>
              </div>

              {/* Phase 2.5.4: Serverless P2P Signaling & Custom TURN Configuration */}
              <div data-settings-section="turn" className="mt-2 pt-3 border-t border-neutral-800 flex flex-col gap-2.5">
                <div>
                  <h4 className="text-xs font-bold text-cyan-200 flex items-center gap-1.5">
                    <Globe className="w-3.5 h-3.5 text-cyan-400" />
                    {t.p2p.turnSectionTitle}
                  </h4>
                  <p className="text-[11px] text-neutral-400 leading-relaxed mt-0.5">
                    {t.p2p.turnSectionDesc}
                  </p>
                </div>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium text-neutral-300">{t.p2p.signalingUrlLabel}</span>
                  <input
                    type="text"
                    placeholder={t.p2p.signalingUrlPlaceholder}
                    value={p2pSignalingUrl}
                    onChange={(e) => setP2PSignalingUrl(e.target.value)}
                    className="bg-neutral-900 border border-neutral-800 rounded-xl px-3 py-2 text-xs text-neutral-200 outline-none focus:border-cyan-500 font-mono"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium text-neutral-300">{t.p2p.turnUrlLabel}</span>
                  <input
                    type="text"
                    placeholder={t.p2p.turnUrlPlaceholder}
                    value={p2pTurnUrls}
                    onChange={(e) => setP2PTurnUrls(e.target.value)}
                    className="bg-neutral-900 border border-neutral-800 rounded-xl px-3 py-2 text-xs text-neutral-200 outline-none focus:border-cyan-500 font-mono"
                  />
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] font-medium text-neutral-300">{t.p2p.turnUsernameLabel}</span>
                    <input
                      type="text"
                      value={p2pTurnUsername}
                      onChange={(e) => setP2PTurnUsername(e.target.value)}
                      className="bg-neutral-900 border border-neutral-800 rounded-xl px-3 py-2 text-xs text-neutral-200 outline-none focus:border-cyan-500 font-mono"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] font-medium text-neutral-300">{t.p2p.turnCredentialLabel}</span>
                    <input
                      type="password"
                      value={p2pTurnCredential}
                      onChange={(e) => setP2PTurnCredential(e.target.value)}
                      className="bg-neutral-900 border border-neutral-800 rounded-xl px-3 py-2 text-xs text-neutral-200 outline-none focus:border-cyan-500 font-mono"
                    />
                  </label>
                </div>

                <label className="flex items-center gap-2 text-[11px] text-neutral-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={p2pTrickleIce}
                    onChange={(e) => setP2PTrickleIce(e.target.checked)}
                    className="rounded border-neutral-700 bg-neutral-900 text-cyan-500 focus:ring-cyan-500"
                  />
                  <span>{t.p2p.trickleIceLabel}</span>
                </label>

                <div className="flex items-center justify-end gap-2">
                  {isP2PSaved && (
                    <span className="text-[11px] text-emerald-400 font-medium">{t.p2p.p2pSettingsSaved}</span>
                  )}
                  <button
                    type="button"
                    onClick={handleSaveP2PSettings}
                    className="px-3.5 py-2 bg-cyan-600 hover:bg-cyan-500 text-white rounded-xl text-xs font-bold transition shrink-0"
                  >
                    {isP2PSaved ? <Check className="w-4 h-4" /> : t.settings.save}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </AtelierModal>
  );
};
