import { MEDIA_IMPORT_ACCEPT } from '../utils/imageImport';
import { pickable } from '../utils/webApp';
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  Camera,
  Eraser,
  BarChart3,
  Check,
  ChevronDown,
  Crop,
  Crown,
  Download,
  Film,
  FilePlus2,
  FolderOpen,
  Grid3X3,
  HelpCircle,
  ImagePlus,
  Keyboard,
  LayoutDashboard,
  LayoutPanelLeft,
  Lock,
  LogIn,
  LogOut,
  Maximize2,
  PanelTop,
  Menu,
  MessageSquare,
  Minimize2,
  Network,
  Monitor,
  Palette,
  PanelRight,
  Printer,
  Puzzle,
  SlidersHorizontal,
  Smartphone,
  Tablet,
  TriangleAlert,
  ArrowLeftRight,
  RotateCcw,
  Save,
  CopyPlus,
  Search,
  Server,
  Settings,
  Timer,
  ZoomIn,
  Users,
  Contrast,
  Hash,
  BookOpen,
  Gauge,
} from 'lucide-react';
import { getPerformanceSettings, setPerformanceSettings, subscribePerformanceSettings } from '../services/performanceSettings';
import { dispatchOpenCanvasSnapshots } from './workspace/useM4ToolsBridge';
import { ADJUSTMENT_KINDS, CanvasModel, CanvasUnit, clampDpi, formatCanvasDimensions, type AdjustmentKind } from '@atelier/shared';
import { useAuth } from '../context/AuthContext';
import { useSocket, useSocketTelemetry } from '../context/SocketContext';
import { memberCardKey, roomMemberCards } from '../utils/roomMembers';
import { WebAppChip } from './WebAppNotes';
import { useI18n } from '../context/I18nContext';
import { OfflineSessionStore } from '../services/offlineStore';
import { useIsCanvasBusyLocked } from '../hooks/useCanvasBusyLock';
import { ApiService } from '../services/api';
import { toggleWindowFullscreen, useWindowFullscreen } from '../services/windowFullscreen';
import { getPanelDisplayTitle } from './workspace/panelIcons';
import { PANEL_GROUPS } from './workspace/panelGroups';
import { useMediaQuery } from './workspace/useMediaQuery';
import { usePixelGrid, togglePixelGrid } from './RulerOverlay';
import { VoiceChatBar } from './VoiceChatBar';
import { OverlayPresence } from './OverlayPresence';
import { ADJUSTMENT_KIND_ICONS } from './adjustmentLayerMenu';
import { setDisplayP3Enabled, useDisplayGamut } from '../engine/color/displayGamutStore';
import { getSoftProofStore, useSoftProof } from '../engine/color/softProofStore';
import { RulerManager } from '../engine/RulerManager';
import { createTrailingThrottle } from '../engine/layerManager/hydrateBudget';
import {
  setColorViewMode,
  toggleGrayscaleView,
  useColorViewState,
  VALUE_STEPS_MAX,
  VALUE_STEPS_MIN,
} from '../engine/color/grayscaleView';
const ConnectGuideModal = React.lazy(() => import('./ConnectGuideModal'));
const ThemePicker = React.lazy(() => import('./ThemePicker').then((m) => ({ default: m.ThemePicker })));
const SoftProofSettingsModal = React.lazy(() => import('./SoftProofSettingsModal').then((m) => ({ default: m.SoftProofSettingsModal })));
const WorkspacePresetsMenu = React.lazy(() => import('./WorkspacePresetsMenu').then((m) => ({ default: m.WorkspacePresetsMenu })));
const WorkspaceCloudflareToggle = React.lazy(() => import('./WorkspaceCloudflareToggle').then((m) => ({ default: m.WorkspaceCloudflareToggle })));
const WorkspaceP2PToggle = React.lazy(() => import('./WorkspaceP2PToggle').then((m) => ({ default: m.WorkspaceP2PToggle })));
import { resolvePluginName, resolvePluginText } from '../plugins/pluginApi';
import { getPluginLabels } from '../plugins/pluginLabels';
import type { InstalledPlugin } from '../plugins/pluginStore';
import {
  makePluginCommandShortcutId,
  makePluginPanelShortcutId,
  makePluginToolShortcutId,
  ShortcutManager,
} from '../engine/ShortcutManager';
import { getPluginToolIcon } from './workspace/pluginToolIcons';
import { makePluginToolKey } from '../plugins/pluginTools';
import { useClearCommand, useWorkspaceModeState, workspaceModeActions } from './workspace/workspaceModeStore';
import { getUserColor } from '../utils/userColors';
import { formatLocalArtistDisplayName } from '../utils/roomJoinGuard';
import {
  BUILTIN_WORKSPACE_IDS, dockActions, useCustomWorkspaces, useDesktopModeAvailable, useDockLayout,
  usePhoneLayout, useTouchCanvasMode, useAutoSwitchAnimationWorkspace, workspaceActions,
} from './workspace/dockStore';
import { setToolStripTop, useToolStripTop } from './workspace/touchCanvasPrefs';
import { useAnchoredPopover } from '../utils/popoverPosition';
import { useEffectiveWidth } from '../hooks/useEffectiveWidth';

const PainterLevelBadge: React.FC<{ visible: boolean }> = ({ visible }) => {
  const { painterLevel } = useSocketTelemetry();
  if (!visible) return null;
  return (
    <span className="rounded px-1 text-[10px] font-semibold" style={{ color: painterLevel.badgeColor }}>
      Lv.{painterLevel.level}
    </span>
  );
};

interface TopNavbarProps {
  currentCanvas?: CanvasModel | null;
  onClearLayer?: () => void;
  hasSelection?: boolean;
  wrapAroundEnabled?: boolean;
  onToggleWrapAround?: () => void;
  onCreateAdjustmentLayer?: (kind: AdjustmentKind) => void;
  onOpenCreateCanvas?: () => void;
  onOpenAuth: () => void;
  onOpenProfile?: () => void;
  onOpenReplay?: () => void;
  onOpenExport?: () => void;
  onOpenCapsule?: () => void;
  onOpenServer?: () => void;
  onOpenSettings?: (tab?: string) => void;
  onOpenCommandPalette?: () => void;
  /** Opens the help centre (with a search already typed in) */
  onOpenHelp?: (query?: string) => void;
  onOpenAdmin?: () => void;
  onOpenChat?: () => void;
  hasUnreadChat?: boolean;
  onToggleTimer?: () => void;
  isTimerOpen?: boolean;
  hasActiveTimer?: boolean;
  onTogglePoll?: () => void;
  isPollOpen?: boolean;
  hasOpenPoll?: boolean;
  onOpenResize?: () => void;
  onOpenGateway?: () => void;
  /** 匯入圖片…: the picked images, each to become a new layer */
  onImportImages?: (files: File[]) => void;
  onOpenProject?: () => void;
  onOpenBatchMigrate?: () => void;
  onSaveProject?: () => void;
  onSaveProjectAs?: () => void;
  /** Save Incremental Version: 畫作_001 → 畫作_002 */
  onSaveIncremental?: () => void;
  onPackShotProject?: () => void;
  /** Absent once the canvas has pages or shots */
  onStartPages?: () => void;
  onShowStorage?: () => void;
  plugins: InstalledPlugin[];
  openPluginPanels?: readonly string[];
  activePluginToolKey?: string | null;
  onManagePlugins: () => void;
  onRunPlugin: (pluginId: string, commandId: string) => void;
  onTogglePluginPanel?: (pluginId: string, panelId: string) => void;
  onSelectPluginTool?: (pluginId: string, toolId: string) => void;
}

type MenuItem =
  | { kind: 'submenu'; id: string; label: string; icon: React.ReactNode; testId?: string; items: MenuItem[] }
  | { kind: 'item'; label: string; icon: React.ReactNode; onSelect: () => void; checked?: boolean; hint?: string; title?: string; testId?: string; disabled?: boolean }
  | { kind: 'sep' }
  | { kind: 'title'; label: string };

/** A small dropdown menu (click to open, Esc / outside click to close). Portaled so horizontal scroll never clips it. */
const DropdownMenu: React.FC<{ label: React.ReactNode; title: string; items?: MenuItem[]; children?: React.ReactNode; align?: 'left' | 'right'; width?: string; buttonClass?: string; protectCanvas?: boolean; testId?: string; disabled?: boolean }> = ({
  label, title, items, children, align = 'left', width = 'w-56', buttonClass = 'atelier-icon-btn h-8 gap-1 px-2 text-xs font-medium', protectCanvas, testId, disabled = false,
}) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const phone = usePhoneLayout();
  const compact = useMediaQuery('(max-width: 760px), (hover: none), (pointer: coarse)');
  const inline = phone || compact;
  const [active, setActive] = useState<{ id: string; button: HTMLButtonElement } | null>(null);
  const flyoutRef = useRef<HTMLDivElement>(null);
  const [flyoutStyle, setFlyoutStyle] = useState<React.CSSProperties>({ visibility: 'hidden' });
  const fallbackWidth = width === 'w-80' ? 320 : width === 'w-64' ? 256 : 224;
  const pos = useAnchoredPopover(open && !disabled, ref, menuRef, { align, gap: 4, margin: 8, fallbackWidth });

  React.useLayoutEffect(() => {
    if (!open) { setActive(null); return; }
    if (inline || !active) return;
    const position = () => {
      const row = active.button.getBoundingClientRect();
      const vw = window.visualViewport?.width ?? window.innerWidth;
      const vh = window.visualViewport?.height ?? window.innerHeight;
      const right = vw - row.right - 8;
      const left = row.left - 8;
      const width = Math.min(256, Math.max(left, right));
      const height = Math.min(vh - 16, (flyoutRef.current?.scrollHeight ?? 0) + 2);
      setFlyoutStyle({
        width, left: right >= width ? row.right : row.left - width,
        top: Math.max(8, Math.min(row.top, vh - height - 8)), maxHeight: vh - 16,
      });
    };
    position();
    const observer = new ResizeObserver(position);
    if (flyoutRef.current) observer.observe(flyoutRef.current);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [open, inline, active, pos.top, pos.left]);

  const renderItems = (entries: MenuItem[]): React.ReactNode => entries.map((item, i) => {
    if (item.kind === 'sep') return <div key={i} className="my-1 h-px bg-neutral-700/70" />;
    if (item.kind === 'title') return <div key={i} className="px-2 pb-1 pt-1.5 text-[10px] font-bold uppercase tracking-wider text-neutral-500">{item.label}</div>;
    if (item.kind === 'submenu') {
      const expanded = active?.id === item.id;
      const expand = (button: HTMLButtonElement) => setActive({ id: item.id, button });
      return (
        <div key={item.id}>
          <button type="button" role="menuitem" aria-expanded={expanded} aria-haspopup="menu" data-testid={item.testId}
            onPointerEnter={event => { if (!inline && event.pointerType === 'mouse') expand(event.currentTarget); }}
            onClick={event => inline && expanded ? setActive(null) : expand(event.currentTarget)}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-neutral-800 aria-expanded:bg-neutral-800 [&>svg]:h-4 [&>svg]:w-4">
            {item.icon}<span className="flex-1">{item.label}</span>
            <span aria-hidden>{inline && expanded ? '▾' : '▸'}</span>
          </button>
          {expanded && (inline
            ? <div role="menu" className="ml-3 border-l border-neutral-700 pl-1">{renderItems(item.items)}</div>
            : createPortal(
              <div ref={flyoutRef} role="menu" className="atelier-popover fixed z-[86] overflow-y-auto p-1.5"
                style={flyoutStyle}>{renderItems(item.items)}</div>, document.body))}
        </div>
      );
    }
    return (
      <button key={i} type="button" role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={item.checked}
        disabled={item.disabled}
        title={item.title} data-testid={item.testId}
        onClick={() => { if (item.disabled) return; item.onSelect(); if (!active || item.checked === undefined) setOpen(false); }}
        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-neutral-200 hover:bg-neutral-800 disabled:pointer-events-none disabled:opacity-45">
        <span className="flex h-4 w-4 items-center justify-center text-neutral-400 [&>svg]:h-3.5 [&>svg]:w-3.5">{item.icon}</span>
        <span className="flex-1">{item.label}</span>
        {item.hint && <kbd className="atelier-kbd">{item.hint}</kbd>}
        {item.checked !== undefined && <Check className={`h-3.5 w-3.5 ${item.checked ? 'text-indigo-400' : 'text-transparent'}`} />}
      </button>
    );
  });

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (document.documentElement.classList.contains('atelier-theme-vt') || ref.current?.contains(target) || flyoutRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      if (protectCanvas && e.target instanceof Element && e.target.closest('.atelier-canvas-viewport')) {
        e.preventDefault();
        e.stopPropagation();
      }
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, protectCanvas]);
  return (
    <div ref={ref} className="relative shrink-0">
      <button type="button" title={title} disabled={disabled} aria-haspopup="menu" aria-expanded={open && !disabled} data-testid={testId} onClick={() => { if (!disabled) setOpen((v) => !v); }} className={`${buttonClass} disabled:pointer-events-none disabled:opacity-45`}>
        {label}
      </button>
      {typeof document !== 'undefined' && createPortal(
        <OverlayPresence open={open && !disabled} kind="popover">
          <div ref={pos.setPopoverEl} role="menu"
            style={{ top: pos.top, left: pos.left, maxHeight: pos.maxHeight }}
            className={`atelier-popover fixed z-[85] ${width} max-w-[calc(100vw-16px)] overflow-y-auto p-1.5`}>
            {children}
            {items && renderItems(items)}
          </div>
        </OverlayPresence>,
        document.body
      )}
    </div>
  );
};


const subscribeRulers = (cb: () => void) => RulerManager.getInstance().subscribe(cb);
const readCanvasGridOn = () => RulerManager.getInstance().state.canvasGrid.enabled;
export const TopNavbar: React.FC<TopNavbarProps> = ({
  currentCanvas,
  wrapAroundEnabled,
  onToggleWrapAround,
  onCreateAdjustmentLayer,
  onOpenCreateCanvas,
  onOpenAuth,
  onOpenProfile,
  onOpenReplay,
  onOpenExport,
  onOpenCapsule,
  onOpenServer,
  onOpenGateway,
  onOpenSettings,
  onOpenCommandPalette,
  onOpenHelp,
  onOpenAdmin,
  onOpenChat,
  hasUnreadChat,
  onToggleTimer,
  isTimerOpen,
  hasActiveTimer,
  onTogglePoll,
  isPollOpen,
  hasOpenPoll,
  onOpenResize,
  onClearLayer, hasSelection,
  onImportImages,
  onOpenProject,
  onOpenBatchMigrate,
  onSaveProject,
  onSaveProjectAs,
  onSaveIncremental,
  onPackShotProject,
  onStartPages,
  onShowStorage,
  plugins,
  openPluginPanels = [],
  activePluginToolKey = null,
  onManagePlugins,
  onRunPlugin,
  onTogglePluginPanel,
  onSelectPluginTool,
}) => {
  const { t, language } = useI18n();
  const pluginText = getPluginLabels(language);
  const { user, isGuest, logout } = useAuth();
  const { isConnected, members, voiceState, joinVoice, leaveVoice, toggleVoiceMute, serverUrl, p2pRoom } = useSocket();
  const memberCards = roomMemberCards(members);
  const isOffline = OfflineSessionStore.isOfflineMode();
  const isLocalDesktop = ApiService.isLocalDesktopServer();
  const layout = useDockLayout();
  const autoAnimation = useAutoSwitchAnimationWorkspace();
  const inAnimation = layout.workspaceId === 'animation';
  const quickWorkspaceLabel = [t.workspacePresets.presets.animation.name, t.workspacePresets.presets.illustration.name].join(' ⇄ ');
  const modeState = useWorkspaceModeState();
  const desktopModeAvailable = useDesktopModeAvailable();
  const phoneLayout = usePhoneLayout();
  const touchCanvas = useTouchCanvasMode();
  const toolStripTop = useToolStripTop();
  const busyLocked = useIsCanvasBusyLocked();
  const importInputRef = useRef<HTMLInputElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const { effectiveWidth, viewportWidth } = useEffectiveWidth(headerRef);
  const isNarrowMobile = viewportWidth < 600;
  // The phone layout keeps the compact ☰ menu when the phone is turned sideways.
  const showDesktopMenus = !phoneLayout && effectiveWidth >= 680;
  const showBrandText = effectiveWidth >= 1020;
  const showCanvasPill = effectiveWidth >= 1140;
  const showVoice = !isNarrowMobile || effectiveWidth >= 768;
  const showVoiceText = effectiveWidth >= 1240;
  const showCloudflareText = effectiveWidth >= 1180;
  const showShareText = effectiveWidth >= 1340;
  const showSettingsText = effectiveWidth >= 840;
  const showServerStatusText = effectiveWidth >= 1300;
  const showProfileName = effectiveWidth >= 1040;
  const showLevelBadge = effectiveWidth >= 1280;
  const showLoginText = effectiveWidth >= 760;
  const showHelpIcon = effectiveWidth >= 680;

  const fileItems: MenuItem[] = [
    ...(onOpenCreateCanvas ? [{ kind: 'item' as const, label: t.navbar.newCanvas, icon: <FilePlus2 />, onSelect: onOpenCreateCanvas, disabled: busyLocked }] : []),
    ...(onOpenProject ? [{ kind: 'item' as const, label: isOffline ? t.navbar.openProject : t.navbar.importCollaborativeProject, icon: <FolderOpen />, hint: 'Ctrl+O', onSelect: onOpenProject, disabled: busyLocked }] : []),
    ...(onOpenBatchMigrate ? [{ kind: 'item' as const, label: t.navbar.batchMigrate, icon: <ArrowLeftRight />, onSelect: onOpenBatchMigrate, disabled: busyLocked, testId: 'navbar-batch-migrate' }] : []),
    ...(onSaveProject && currentCanvas ? [{ kind: 'item' as const, label: t.navbar.saveProject, icon: <Save />, hint: 'Ctrl+S', onSelect: onSaveProject, disabled: busyLocked, testId: 'navbar-save-project' }] : []),
    ...(onSaveProjectAs && currentCanvas ? [{ kind: 'item' as const, label: t.navbar.saveProjectAs, icon: <Download />, hint: 'Ctrl+Shift+S', onSelect: onSaveProjectAs, disabled: busyLocked }] : []),
    ...(onSaveIncremental && currentCanvas ? [{ kind: 'item' as const, label: t.navbar.saveIncremental, icon: <CopyPlus />, hint: 'Ctrl+Alt+Shift+S', onSelect: onSaveIncremental, disabled: busyLocked, testId: 'navbar-save-incremental' }] : []),
    ...(onPackShotProject && currentCanvas ? [{ kind: 'item' as const, label: t.shots.pack, icon: <Archive />, onSelect: onPackShotProject, disabled: busyLocked, testId: 'navbar-pack-shot-project' }] : []),
    ...(onShowStorage && currentCanvas ? [{ kind: 'item' as const, label: t.navbar.projectStorage, icon: <FolderOpen />, onSelect: onShowStorage, disabled: busyLocked }] : []),
    ...(onOpenResize && currentCanvas ? [{ kind: 'item' as const, label: `${t.canvas.resizeTitle}…`, icon: <Crop />, onSelect: onOpenResize, disabled: busyLocked }] : []),
    ...(currentCanvas ? [{ kind: 'item' as const, label: t.canvasSnapshots.menuItem, icon: <Camera />, onSelect: dispatchOpenCanvasSnapshots, disabled: busyLocked, testId: 'navbar-canvas-snapshots' }] : []),
    ...(onStartPages && currentCanvas && !isGuest ? [{ kind: 'item' as const, label: t.pages.menu, icon: <BookOpen />, onSelect: onStartPages, disabled: busyLocked, testId: 'navbar-start-pages' }] : []),
    { kind: 'sep' },
    ...(onImportImages && currentCanvas && !isGuest ? [{ kind: 'item' as const, label: `${t.navbar.importMedia}…`, testId: 'navbar-import-media', icon: <ImagePlus />, onSelect: () => importInputRef.current?.click(), disabled: busyLocked }] : []),
    ...(onOpenExport ? [{ kind: 'item' as const, label: `${t.navbar.export} (PNG/PSD/ORA/KRA)…`, icon: <Download />, onSelect: onOpenExport, disabled: busyLocked }] : []),
    ...(onOpenReplay ? [{ kind: 'item' as const, label: t.navbar.replay, icon: <Film />, onSelect: onOpenReplay, disabled: busyLocked }] : []),
    ...(onOpenCapsule ? [{ kind: 'item' as const, label: t.navbar.timeCapsule, icon: <Archive />, onSelect: onOpenCapsule, disabled: busyLocked }] : []),
    { kind: 'sep' },
    ...(onOpenGateway ? [{ kind: 'item' as const, label: t.server.switchMode, icon: <ArrowLeftRight />, onSelect: onOpenGateway, disabled: busyLocked }] : []),
    ...(onOpenServer ? [{ kind: 'item' as const, label: t.server.title, icon: <Server />, onSelect: onOpenServer, disabled: busyLocked }] : []),
  ];

  const clearCommand = useClearCommand(currentCanvas?.id);
  const clear = onClearLayer ?? clearCommand?.onClearLayer;
  const editItems: MenuItem[] = currentCanvas && clear ? [{
    kind: 'item', testId: 'menu-edit-clear-layer', icon: <Eraser />,
    label: (hasSelection ?? clearCommand?.hasSelection) ? t.layers.clearSelectionContent : t.workspaceModes.actions.clearLayer,
    onSelect: clear, disabled: busyLocked,
  }] : [];
  const layerItems: MenuItem[] = onCreateAdjustmentLayer ? [
    { kind: 'title', label: t.layers.adjustment.add },
    ...ADJUSTMENT_KINDS.map((kind): MenuItem => {
      const Icon = ADJUSTMENT_KIND_ICONS[kind];
      return { kind: 'item', label: t.layers.adjustment.kinds[kind], icon: <Icon aria-hidden />, onSelect: () => onCreateAdjustmentLayer(kind), disabled: busyLocked };
    }),
  ] : [];

  if (currentCanvas) layerItems.unshift({
    kind: 'item', testId: 'menu-sketch-cleanup', label: t.sketchCleanup.title + '…', icon: <Eraser />,
    onSelect: () => window.dispatchEvent(new CustomEvent('lumina:sketch-cleanup')), disabled: busyLocked,
  });

  // 檢視: soft proof and gamut warning only recolour this screen (see SoftProofController)
  const gamut = useDisplayGamut();
  const softProof = useSoftProof();
  const colorView = useColorViewState();
  const grayscaleView = colorView.mode === 'grayscale';
  const performanceBarOn = useSyncExternalStore(subscribePerformanceSettings, getPerformanceSettings, getPerformanceSettings).showPerformanceStatusBar;
  const canvasGridOn = useSyncExternalStore(subscribeRulers, readCanvasGridOn);
  const [proofSettingsOpen, setProofSettingsOpen] = useState(false);
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const customWorkspaces = useCustomWorkspaces();
  const proofProfileLabel = softProof.profiles.find((p) => p.id === softProof.settings.profileId)?.label;
  const windowFullscreen = useWindowFullscreen();
  const canvasViewItems: MenuItem[] = currentCanvas ? [
    { kind: 'sep' },
    { kind: 'item', label: t.canvas.grayscaleViewButton, icon: <Contrast />, checked: grayscaleView, title: t.canvas.grayscaleView,
      hint: ShortcutManager.getInstance().getDisplayLabel(ShortcutManager.getInstance().getComboForAction('action_view_grayscale')) || undefined,
      testId: 'view-menu-grayscale', onSelect: () => toggleGrayscaleView() },
    ...(gamut.supported ? [{
      kind: 'item' as const, label: t.colorDepth.displayP3Toggle, icon: <Contrast />, checked: gamut.enabled,
      title: t.colorDepth.displayP3Hint, testId: 'view-menu-display-p3', onSelect: () => setDisplayP3Enabled(!gamut.enabled),
    }] : []),
    { kind: 'item', label: t.canvas.colorViewProtanopia, icon: <Contrast />, checked: colorView.mode === 'protanopia',
      testId: 'view-menu-protanopia', onSelect: () => setColorViewMode(colorView.mode === 'protanopia' ? 'normal' : 'protanopia') },
    { kind: 'item', label: t.canvas.colorViewDeuteranopia, icon: <Contrast />, checked: colorView.mode === 'deuteranopia',
      testId: 'view-menu-deuteranopia', onSelect: () => setColorViewMode(colorView.mode === 'deuteranopia' ? 'normal' : 'deuteranopia') },
    { kind: 'item', label: t.canvas.colorViewTritanopia, icon: <Contrast />, checked: colorView.mode === 'tritanopia',
      testId: 'view-menu-tritanopia', onSelect: () => setColorViewMode(colorView.mode === 'tritanopia' ? 'normal' : 'tritanopia') },
    { kind: 'item', label: t.canvas.colorViewValueSteps.replace('{n}', String(colorView.valueSteps)), icon: <Contrast />, checked: colorView.mode === 'value_steps',
      testId: 'view-menu-value-steps', onSelect: () => {
        if (colorView.mode !== 'value_steps') setColorViewMode('value_steps', colorView.valueSteps);
        else if (colorView.valueSteps < VALUE_STEPS_MAX) setColorViewMode('value_steps', colorView.valueSteps + 1);
        else setColorViewMode('normal', VALUE_STEPS_MIN);
      } },
    { kind: 'item', label: t.rulers.gridTitle, icon: <Hash />, checked: canvasGridOn,
      hint: ShortcutManager.getInstance().getDisplayLabel(ShortcutManager.getInstance().getComboForAction('action_view_grid')) || undefined,
      testId: 'view-menu-grid', onSelect: () => RulerManager.getInstance().toggleCanvasGrid() },
    { kind: 'item', label: t.softProof.menuProof, icon: <Printer />, checked: softProof.settings.enabled, title: proofProfileLabel,
      testId: 'view-menu-soft-proof', onSelect: () => getSoftProofStore().toggleEnabled() },
    { kind: 'item', label: t.softProof.menuGamut, icon: <TriangleAlert />, checked: softProof.settings.gamutWarning, title: proofProfileLabel,
      testId: 'view-menu-gamut-warning', onSelect: () => getSoftProofStore().toggleGamutWarning() },
    { kind: 'item', label: t.settings.perfStatusBarLabel, icon: <Gauge />, checked: performanceBarOn, title: t.settings.perfStatusBarDesc,
      testId: 'view-menu-performance-bar', onSelect: () => setPerformanceSettings({ showPerformanceStatusBar: !performanceBarOn }) },
    { kind: 'sep' },
    { kind: 'item', label: `${t.softProof.menuSettings}…`, icon: <SlidersHorizontal />, testId: 'view-menu-proof-settings', onSelect: () => setProofSettingsOpen(true) },
  ] : [];

  const pixelGrid = usePixelGrid();
  const viewItems: MenuItem[] = [{
    kind: 'item', label: t.canvas.pixelGrid, icon: <Grid3X3 />, checked: pixelGrid,
    testId: 'toggle-pixel-grid', onSelect: togglePixelGrid,
  }, {
    kind: 'item',
    label: t.navbar.toggleFullscreen,
    icon: windowFullscreen ? <Minimize2 /> : <Maximize2 />,
    checked: windowFullscreen,
    hint: 'F11',
    testId: 'view-menu-window-fullscreen',
    onSelect: () => void toggleWindowFullscreen(),
  }, ...canvasViewItems];

  const shortcutMgr = ShortcutManager.getInstance();
  const [, setShortcutTick] = useState(0);
  useEffect(() => shortcutMgr.subscribe(() => setShortcutTick((v) => v + 1)), [shortcutMgr]);

  const timelineItem: MenuItem = {
    kind: 'item' as const,
    label: t.animation.timeline,
    icon: <Film />,
    hint: shortcutMgr.getDisplayLabel(shortcutMgr.getComboForAction('action_studio_timeline')) || undefined,
    testId: 'window-toggle-timeline',
    onSelect: () => window.dispatchEvent(new Event('atelier:toggle-timeline')),
  };
  const windowItems: MenuItem[] = [
    { kind: 'submenu', id: 'workspace', label: t.panelGroups.workspace, icon: <LayoutDashboard />, testId: 'window-submenu-workspace', items: [
      ...BUILTIN_WORKSPACE_IDS.map((id) => ({
        kind: 'item' as const,
        label: t.workspacePresets.presets[id].name,
        icon: <LayoutDashboard />,
        checked: layout.workspaceId === id,
        title: t.workspacePresets.presets[id].desc,
        testId: `window-workspace-${id}`,
        onSelect: () => { workspaceActions.apply(id); },
      })),
      { kind: 'item', label: t.animation.autoSwitchWorkspace,
        icon: <Film />, checked: autoAnimation, onSelect: () => workspaceActions.setAutoSwitchAnimationWorkspace(!autoAnimation) },
      { kind: 'item', label: t.animation.resetWorkspace,
        icon: <LayoutDashboard />, onSelect: () => workspaceActions.resetWorkspaceSnapshot(layout.workspaceId ?? 'illustration') },
      ...customWorkspaces.map((preset) => ({
        kind: 'item' as const,
        label: preset.name,
        icon: <LayoutDashboard />,
        checked: layout.workspaceId === preset.id,
        onSelect: () => { workspaceActions.apply(preset.id); },
      })),
      { kind: 'item', label: t.workspacePresets.manage, icon: <LayoutDashboard />, testId: 'window-workspace-manage', onSelect: () => setWorkspaceMenuOpen(true) },
    ] },
    ...PANEL_GROUPS.map(({ id, panels }): MenuItem => ({
      kind: 'submenu', id, label: t.panelGroups[id], testId: `window-submenu-${id}`,
      icon: { drawing: <LayoutPanelLeft />, color: <Palette />, animation: <Film />, advanced: <SlidersHorizontal /> }[id],
      items: [
        ...(id === 'animation' ? [timelineItem] : []),
        ...panels.map((panel): MenuItem => ({
          kind: 'item', label: getPanelDisplayTitle(panel, t), icon: <LayoutPanelLeft />,
          checked: layout.panels[panel].visible, onSelect: () => dockActions.toggle(panel),
        })),
      ],
    })),
    { kind: 'submenu', id: 'layout', label: t.panelGroups.layout, icon: <Monitor />, testId: 'window-submenu-layout', items: [
      { kind: 'title', label: t.workspaceModes.title },
      {
        kind: 'item',
        label: t.workspaceModes.modes.professional.name,
        icon: <Monitor />,
        checked: modeState.mode === 'professional',
        title: t.workspaceModes.modes.professional.desc,
        testId: 'window-mode-professional',
        onSelect: () => workspaceModeActions.setMode('professional'),
      },
      {
        kind: 'item',
        label: t.workspaceModes.modes.tabletMinimal.name,
        icon: <Tablet />,
        checked: modeState.mode === 'tablet-minimal',
        title: t.workspaceModes.modes.tabletMinimal.desc,
        testId: 'window-mode-tablet-minimal',
        onSelect: () => workspaceModeActions.setMode('tablet-minimal'),
      },
      {
        kind: 'item',
        label: t.workspaceModes.modes.pocket.name,
        icon: <Smartphone />,
        checked: modeState.mode === 'pocket',
        title: t.workspaceModes.modes.pocket.desc,
        testId: 'window-mode-pocket',
        onSelect: () => workspaceModeActions.setMode('pocket'),
      },
      ...(!phoneLayout ? [{
        kind: 'item' as const,
        label: t.workspaceModes.modes.desktopMinimal.name,
        icon: <SlidersHorizontal />,
        checked: modeState.mode === 'desktop-minimal',
        title: t.workspaceModes.modes.desktopMinimal.desc,
        testId: 'window-mode-desktop-minimal',
        onSelect: () => workspaceModeActions.setMode('desktop-minimal'),
      }] : []),
      {
        kind: 'item',
        label: t.workspaceModes.edgeToEdge,
        icon: <Maximize2 />,
        checked: modeState.edgeToEdgeCanvas,
        title: t.workspaceModes.edgeToEdgeDesc,
        testId: 'window-edge-to-edge',
        onSelect: () => workspaceModeActions.setEdgeToEdgeCanvas(!modeState.edgeToEdgeCanvas),
      },
      ...(touchCanvas && modeState.mode === 'professional' ? [{
        kind: 'item' as const,
        label: t.touchUi.toolStripTop,
        icon: <PanelTop />,
        checked: toolStripTop,
        title: t.touchUi.toolStripTopDesc,
        testId: 'window-tool-strip-top',
        onSelect: () => setToolStripTop(!toolStripTop),
      }] : []),
      { kind: 'sep' },
      ...(onToggleWrapAround ? [{
        kind: 'item' as const,
        label: t.canvas.wrapAround,
        icon: <Grid3X3 />,
        checked: Boolean(wrapAroundEnabled),
        hint: shortcutMgr.getDisplayLabel(shortcutMgr.getComboForAction('action_view_wrap_around')) || undefined,
        onSelect: onToggleWrapAround,
      }, { kind: 'sep' as const }] : []),
      { kind: 'item', label: t.navbar.swapPanels, icon: <ArrowLeftRight />, onSelect: () => dockActions.swapDocks() },
      {
        kind: 'item',
        label: t.navbar.toolbarOnRight,
        icon: <PanelRight />,
        checked: layout.railSide === 'right',
        onSelect: () => dockActions.setRailSide(layout.railSide === 'right' ? 'left' : 'right'),
      },
      // Phones: desktop vs phone layout. Touch tablets: floating windows. Hidden where a mouse makes it moot.
      ...(desktopModeAvailable ? [{
        kind: 'item' as const,
        label: t.navbar.desktopMode,
        icon: <Monitor />,
        checked: layout.desktopMode,
        title: t.navbar.desktopModeTooltip,
        onSelect: () => dockActions.setDesktopMode(!layout.desktopMode),
      }] : []),
      { kind: 'item', label: t.common.reset, icon: <RotateCcw />, onSelect: () => dockActions.reset() },
      { kind: 'item', label: `${t.settings.uiScale}…`, icon: <ZoomIn />, onSelect: () => onOpenSettings?.('general') },
    ] },
  ];

  const openPanelSet = new Set(openPluginPanels);
  const enabledPlugins = plugins.filter((plugin) => plugin.enabled);
  const pluginSectionItems: MenuItem[] = [];
  for (const { manifest } of enabledPlugins) {
    const panels =
      (manifest.apiVersion === 2 || manifest.apiVersion === 3) && manifest.permissions.includes('ui:panel') ? manifest.panels : [];
    const tools =
      (manifest.apiVersion === 2 || manifest.apiVersion === 3) && manifest.permissions.includes('tools') ? (manifest.tools ?? []) : [];
    const commands =
      manifest.apiVersion === 1 || manifest.permissions.includes('commands') ? manifest.commands : [];
    if (!panels.length && !tools.length && !commands.length) continue;

    if (pluginSectionItems.length > 0) pluginSectionItems.push({ kind: 'sep' });
    pluginSectionItems.push({ kind: 'title', label: resolvePluginName(manifest, language) });

    for (const tool of tools) {
      const ToolIcon = getPluginToolIcon(tool.icon);
      const toolCombo = shortcutMgr.getComboForAction(makePluginToolShortcutId(manifest.id, tool.id));
      const toolKey = makePluginToolKey(manifest.id, tool.id);
      pluginSectionItems.push({
        kind: 'item',
        label: resolvePluginText(tool.label, tool.i18nLabel, language),
        icon: <ToolIcon />,
        checked: activePluginToolKey === toolKey,
        hint: toolCombo ? shortcutMgr.getDisplayLabel(toolCombo) : undefined,
        onSelect: () => onSelectPluginTool?.(manifest.id, tool.id),
      });
    }

    if (tools.length > 0 && (panels.length > 0 || commands.length > 0)) {
      pluginSectionItems.push({ kind: 'sep' });
    }

    for (const panel of panels) {
      const panelCombo = shortcutMgr.getComboForAction(makePluginPanelShortcutId(manifest.id, panel.id));
      pluginSectionItems.push({
        kind: 'item',
        label: resolvePluginText(panel.title, panel.i18nTitle, language),
        icon: <LayoutPanelLeft />,
        checked: openPanelSet.has(`${manifest.id}:${panel.id}`),
        hint: panelCombo ? shortcutMgr.getDisplayLabel(panelCombo) : undefined,
        onSelect: () => onTogglePluginPanel?.(manifest.id, panel.id),
      });
    }

    if (panels.length > 0 && commands.length > 0) {
      pluginSectionItems.push({ kind: 'sep' });
    }

    let lastGroup: string | undefined;
    if (manifest.apiVersion === 2 || manifest.apiVersion === 3) {
      if (manifest.permissions.includes('commands')) {
        manifest.commands.forEach((command, idx) => {
          const group = command.group;
          if (idx > 0 && group !== lastGroup) {
            pluginSectionItems.push({ kind: 'sep' });
          }
          lastGroup = group;
          const cmdLabel = resolvePluginText(command.label, command.i18nLabel, language);
          const cmdCombo = shortcutMgr.getComboForAction(makePluginCommandShortcutId(manifest.id, command.id));
          pluginSectionItems.push({
            kind: 'item',
            label: cmdLabel,
            icon: <Puzzle />,
            hint: cmdCombo ? shortcutMgr.getDisplayLabel(cmdCombo) : undefined,
            onSelect: () => onRunPlugin(manifest.id, command.id),
          });
        });
      }
    } else {
      manifest.commands.forEach((command) => {
        const cmdCombo = shortcutMgr.getComboForAction(makePluginCommandShortcutId(manifest.id, command.id));
        pluginSectionItems.push({
          kind: 'item',
          label: command.label,
          icon: <Puzzle />,
          hint: cmdCombo ? shortcutMgr.getDisplayLabel(cmdCombo) : undefined,
          onSelect: () => onRunPlugin(manifest.id, command.id),
        });
      });
    }
  }

  const pluginItems: MenuItem[] = [
    { kind: 'item', label: pluginText.manage, icon: <Puzzle />, onSelect: onManagePlugins },
    { kind: 'sep' },
    ...pluginSectionItems,
    ...(!pluginSectionItems.length ? [{ kind: 'title' as const, label: pluginText.noCommands }] : []),
  ];
  const helpItems: MenuItem[] = [
    { kind: 'item', label: t.help.centerTitle, icon: <HelpCircle />, hint: 'F1', onSelect: () => onOpenHelp?.() },
    { kind: 'item', label: t.settings.tabShortcuts, icon: <Keyboard />, onSelect: () => onOpenSettings?.('shortcuts') },
  ];

  const membersOpen = layout.panels.members.visible;
  const isElectron = typeof window !== 'undefined' && Boolean((window as any).atelierDesktop?.isElectron);
  const isMac = typeof window !== 'undefined' && (window as any).atelierDesktop?.platform === 'darwin';
  const [zoomPct, setZoomPct] = useState(100);
  const [connectGuideOpen, setConnectGuideOpen] = useState(false);

  useEffect(() => {
    setZoomPct(100);
    const zoom = createTrailingThrottle<number>(setZoomPct, 80);
    const onZoom = (e: Event) => {
      const z = (e as CustomEvent<number>).detail;
      if (Number.isFinite(z)) zoom.push(Math.round(z * 1000) / 10);
    };
    window.addEventListener('atelier:zoom', onZoom);
    return () => {
      window.removeEventListener('atelier:zoom', onZoom);
      zoom.cancel();
    };
  }, [currentCanvas?.id]);

  const docUnit: CanvasUnit = currentCanvas?.unit || 'px';
  const docDpi = clampDpi(currentCanvas?.dpi ?? 300);
  const docInfoFull = currentCanvas
    ? `${currentCanvas.title} (${formatCanvasDimensions(currentCanvas.width, currentCanvas.height, docUnit, docDpi)} ${docDpi}dpi ${zoomPct.toFixed(1)}% : RGB:sRGB IEC61966-2.1) - Lumina Drift`
    : 'Lumina Drift 流光 — 專業電繪與即時協同畫室';

  useEffect(() => {
    if (typeof document !== 'undefined') document.title = docInfoFull;
  }, [docInfoFull]);

  const brand = (compact: boolean) => {
    const subBrand = !compact && t.brand && t.brand !== 'Lumina Drift' ? t.brand : '';
    const showText = compact || showBrandText;
    const content = <>
      <img src={`${(import.meta as any).env?.BASE_URL || './'}logo.svg`} alt="" className={`${compact ? 'h-3.5 w-3.5' : 'h-7 w-7'} shrink-0`} />
      {showText && (
        <span className={compact ? 'font-semibold text-neutral-100' : 'whitespace-nowrap text-sm font-semibold text-white'}>
          Lumina Drift{subBrand && <span className="font-normal text-neutral-400"> {subBrand}</span>}
        </span>
      )}
    </>;
    const layout = `flex shrink-0 items-center gap-1.5 ${compact ? 'px-1' : 'pr-1'}`;
    return onOpenGateway ? (
      <button type="button" onClick={onOpenGateway} aria-label={`Lumina Drift — ${t.server.switchMode}`}
        className={`${layout} atelier-no-drag rounded-md hover:bg-neutral-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-400`}>
        {content}
      </button>
    ) : <div className={layout}>{content}</div>;
  };

  return (
    <>
      {isElectron && !windowFullscreen && (
        <div
          className="atelier-drag-region flex h-7 shrink-0 items-center justify-between border-b border-neutral-800/90 bg-neutral-950 px-2.5 text-[11px] text-neutral-300 select-none"
          style={isMac ? { paddingLeft: '76px', minHeight: '28px' } : { paddingRight: '142px', minHeight: '28px' }}
        >
          {brand(true)}
          <div className="mx-3 min-w-0 flex-1 truncate text-center font-medium tabular-nums text-neutral-200" title={docInfoFull}>
            {currentCanvas ? (
              <>
                <span className="font-semibold text-neutral-100">{currentCanvas.title}</span>
                <span className="mx-1.5 text-neutral-400">
                  ({formatCanvasDimensions(currentCanvas.width, currentCanvas.height, docUnit, docDpi)} {docDpi}dpi {zoomPct.toFixed(1)}% : RGB:sRGB IEC61966-2.1)
                </span>
              </>
            ) : (
              <span>{docInfoFull}</span>
            )}
          </div>
        </div>
      )}
    <header ref={headerRef} data-busy-locked={busyLocked ? 'true' : undefined} aria-busy={busyLocked || undefined} className={`atelier-chrome relative z-40 flex shrink-0 select-none items-center gap-1 border-b px-2 ${isNarrowMobile ? 'h-11' : 'min-h-11 flex-wrap py-0.5'} ${busyLocked ? 'pointer-events-none opacity-75' : ''}`}>
      {onImportImages && (
        <input ref={importInputRef} type="file" accept={pickable(MEDIA_IMPORT_ACCEPT)} multiple hidden disabled={busyLocked}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = ''; // the same file can be picked again
            if (files.length && !busyLocked) onImportImages(files);
          }} />
      )}
      {/* Brand */}
      {brand(false)}

      {/* Menus: full on wide layout, compact ☰ when narrow or heavily scaled */}
      {showDesktopMenus ? (
        <div className="flex shrink-0 items-center">
          <DropdownMenu label={<>{t.navbar.file}<ChevronDown className="h-3 w-3" /></>} title={t.navbar.file} items={fileItems} disabled={busyLocked} testId="navbar-file-menu" />
          {editItems.length > 0 && <DropdownMenu label={<>{t.common.edit}<ChevronDown className="h-3 w-3" /></>}
            title={t.common.edit} items={editItems} disabled={busyLocked} />}
          {layerItems.length > 0 && (
            <DropdownMenu label={<>{t.navbar.layerMenu}<ChevronDown className="h-3 w-3" /></>} title={t.navbar.layerMenu} items={layerItems} disabled={busyLocked} />
          )}
          <DropdownMenu label={<>{t.navbar.view}<ChevronDown className="h-3 w-3" /></>} title={t.navbar.view} items={viewItems} testId="navbar-view-menu" disabled={busyLocked} />
          <DropdownMenu label={<>{t.navbar.window}<ChevronDown className="h-3 w-3" /></>} title={t.navbar.window} items={windowItems} disabled={busyLocked} />
          <DropdownMenu label={<>{pluginText.menu}<ChevronDown className="h-3 w-3" /></>} title={pluginText.menu} items={pluginItems} width="w-64" disabled={busyLocked} />
          <DropdownMenu label={<>{t.navbar.help}<ChevronDown className="h-3 w-3" /></>} title={t.navbar.help} items={helpItems} disabled={busyLocked} />
        </div>
      ) : (
        <div className="shrink-0">
          <DropdownMenu label={<Menu className="h-4 w-4" />} title={t.navbar.file} buttonClass="atelier-icon-btn h-8 w-8" disabled={busyLocked}
            items={[
              ...(!isOffline && !isLocalDesktop ? [{
                kind: 'title' as const,
                label: isGuest ? t.navbar.loginRegister : (user?.displayName || user?.username || t.navbar.userProfile),
              }, ...(isGuest
                ? [{ kind: 'item' as const, label: t.navbar.loginRegister, icon: <LogIn />, onSelect: onOpenAuth }]
                : [
                    ...(onOpenProfile ? [{ kind: 'item' as const, label: t.navbar.userProfile, icon: <Users />, onSelect: onOpenProfile }] : []),
                    { kind: 'item' as const, label: t.navbar.logout, icon: <LogOut />, onSelect: logout },
                  ]), { kind: 'sep' as const }] : []),
              { kind: 'title', label: t.navbar.file }, ...fileItems, { kind: 'sep' },
              ...(editItems.length ? [{ kind: 'title' as const, label: t.common.edit }, ...editItems, { kind: 'sep' as const }] : []),
              ...(layerItems.length > 0 ? [{ kind: 'title' as const, label: t.navbar.layerMenu }, ...layerItems, { kind: 'sep' as const }] : []),
              { kind: 'title', label: t.navbar.view }, ...viewItems, { kind: 'sep' },
              { kind: 'title', label: t.navbar.window }, ...windowItems, { kind: 'sep' },
              { kind: 'title', label: pluginText.menu }, ...pluginItems, { kind: 'sep' }, ...helpItems,
            ]} />
        </div>
      )}

      {currentCanvas && showCanvasPill && (
        <div className="ml-1 flex min-w-0 max-w-[220px] items-center gap-1.5 overflow-hidden rounded-md bg-neutral-950/50 px-2 py-1 text-xs" title={currentCanvas.title}>
          {currentCanvas.hasPassword && <span title={t.navbar.passwordProtected} className="inline-flex shrink-0"><Lock className="h-3 w-3 shrink-0 text-amber-400" aria-label={t.navbar.passwordRoom} /></span>}
          <span className="min-w-0 truncate font-medium text-neutral-100">{currentCanvas.title}</span>
        </div>
      )}

      <div className="ml-auto flex min-w-0 items-center gap-1 py-0.5">
      <div className="flex min-w-0 items-center gap-1 overflow-x-auto no-scrollbar">
        {/* Who is here: opens the floating members window */}
        <WebAppChip canvas={currentCanvas} inRoom={p2pRoom.active || !isOffline} compact={effectiveWidth < 1360} onSave={() => onSaveProject?.()}>
          <button type="button" onClick={() => dockActions.toggle('members')} aria-pressed={membersOpen}
            title={t.navbar.onlineUsers} className="atelier-icon-btn h-8 shrink-0 gap-1.5 px-1.5">
            <span className="flex -space-x-1.5">
              {memberCards.slice(0, 3).map((m) => (
                <span key={memberCardKey(m)} className="flex h-5 w-5 items-center justify-center overflow-hidden rounded-full border-2 border-neutral-900 text-[9px] font-bold"
                  style={{ backgroundColor: m.color || getUserColor(m.userId).hex, color: '#fff' }}>
                  {m.avatarUrl ? <img src={m.avatarUrl} alt="" className="h-full w-full object-cover" /> : (formatLocalArtistDisplayName(m.displayName, language) || '?')[0].toUpperCase()}
                </span>
              ))}
              {memberCards.length === 0 && <Users className="h-4 w-4" />}
            </span>
            <span className="text-xs tabular-nums">{memberCards.length}</span>
          </button>
        </WebAppChip>

        {onToggleTimer && (
          <button
            type="button"
            data-testid="topbar-room-timer-btn"
            onClick={onToggleTimer}
            aria-pressed={Boolean(isTimerOpen)}
            title={t.roomCollab.timerTitle}
            aria-label={t.roomCollab.timerTitle}
            className={`atelier-icon-btn relative h-8 w-8 shrink-0 ${isTimerOpen ? 'text-indigo-300' : ''}`}
          >
            <Timer className="h-4 w-4" />
            {hasActiveTimer && (
              <span aria-hidden="true" className="absolute right-1 top-1 h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
            )}
          </button>
        )}

        {onTogglePoll && (
          <button
            type="button"
            data-testid="topbar-room-poll-btn"
            onClick={onTogglePoll}
            aria-pressed={Boolean(isPollOpen)}
            title={t.roomCollab.pollTitle}
            aria-label={t.roomCollab.pollTitle}
            className={`atelier-icon-btn relative h-8 w-8 shrink-0 ${isPollOpen ? 'text-indigo-300' : ''}`}
          >
            <BarChart3 className="h-4 w-4" />
            {hasOpenPoll && (
              <span aria-hidden="true" className="absolute right-1 top-1 h-2 w-2 rounded-full bg-amber-400 animate-pulse" />
            )}
          </button>
        )}

        {onOpenChat && (
          <button type="button" onClick={onOpenChat} title={t.collab.liveChat} aria-label={t.collab.liveChat} className="atelier-icon-btn relative h-8 w-8 shrink-0">
            <MessageSquare className="h-4 w-4" />
            {hasUnreadChat && <span data-chat-unread="" aria-hidden="true" className="absolute right-1 top-1 h-2 w-2 rounded-full bg-indigo-400" />}
          </button>
        )}

        {!isNarrowMobile && (
          <button type="button" data-testid="quick-workspace-anim-toggle" aria-pressed={inAnimation}
            title={quickWorkspaceLabel} aria-label={quickWorkspaceLabel} onClick={() => workspaceActions.toggleAnimationWorkspace()}
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded hover:bg-white/10 ${inAnimation ? 'bg-sky-500/20 text-sky-300' : 'text-neutral-300'}`}>
            <Film className="h-4 w-4" />
          </button>
        )}

        {(!isOffline || p2pRoom.active) && showVoice && (
          <div className="shrink-0">
            <VoiceChatBar voiceState={voiceState} onJoinVoice={joinVoice} onLeaveVoice={leaveVoice} onToggleMute={toggleVoiceMute} currentUserName={user?.displayName} compact={!showVoiceText} />
          </div>
        )}

        {/* Solo (offline, no P2P room): no multiplayer buttons here; P2P and connecting live in the multiplayer entry */}
        {(p2pRoom.active || (!isOffline && isNarrowMobile)) && (
          <React.Suspense fallback={null}>
            <WorkspaceP2PToggle compact={isNarrowMobile} onOpenP2PPanel={onOpenServer ?? (() => setConnectGuideOpen(true))} />
          </React.Suspense>
        )}

        {/* 聯機: how to paint together (same Wi-Fi, Tailscale / ZeroTier One, a public link), in the accent colours so it is easy to find.
            Multiplayer only: solo mode does not show it */}
        {(!isOffline || p2pRoom.active) && <button type="button" onClick={() => setConnectGuideOpen(true)} title={t.connectGuide.buttonTitle} aria-label={t.connectGuide.buttonTitle}
          className="atelier-connect-btn flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-cyan-400/45 bg-gradient-to-r from-cyan-500/20 via-indigo-500/20 to-fuchsia-500/20 px-2 text-xs font-semibold text-cyan-50 transition hover:border-cyan-300/80">
          <Network className="h-4 w-4 shrink-0 text-cyan-300" />
          <span className="whitespace-nowrap">{t.connectGuide.button}</span>
        </button>}

        {!isOffline && (
          <React.Suspense fallback={null}>
            <WorkspaceCloudflareToggle enabled serverUrl={serverUrl} canvasId={currentCanvas?.id} compactCloudflare={!showCloudflareText} compactShare={!showShareText} />
          </React.Suspense>
        )}

        <DropdownMenu label={<Palette className="h-4 w-4" />} title={t.settings.themeSelect} align="right" width="w-80" buttonClass="atelier-icon-btn h-8 w-8 shrink-0" protectCanvas>
          <div className="p-1.5">
            <div className="mb-2 text-[11px] font-semibold text-neutral-300">{t.settings.themeSelect}</div>
            <React.Suspense fallback={null}>
              <ThemePicker compact />
            </React.Suspense>
          </div>
        </DropdownMenu>

        {onOpenCommandPalette && (
          <button
            type="button"
            data-testid="navbar-command-palette"
            aria-label={t.commandPalette.title}
            aria-keyshortcuts="Control+K Meta+K"
            aria-haspopup="dialog"
            title={`${t.commandPalette.title} (Ctrl+K)`}
            disabled={busyLocked}
            onClick={onOpenCommandPalette}
            className="atelier-icon-btn h-8 shrink-0 gap-1.5 px-2 disabled:opacity-45"
          >
            <Search aria-hidden className="h-4 w-4" />
            {!isNarrowMobile && <kbd aria-hidden className="text-[10px]">Ctrl+K</kbd>}
          </button>
        )}

        {onOpenHelp && showHelpIcon && (
          <button type="button" onClick={() => onOpenHelp()} title={`${t.navbar.help} (F1)`} aria-label={t.navbar.help} className="atelier-icon-btn inline-flex h-8 w-8 shrink-0">
            <HelpCircle className="h-4 w-4" />
          </button>
        )}

        {/* Labelled and in the accent colour: the one place for 介面縮放, themes, shortcuts, server */}
        {onOpenSettings && (
          <button type="button" onClick={() => onOpenSettings()} title={t.navbar.settings} aria-label={t.navbar.settings}
            className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-indigo-500/70 bg-indigo-600/20 px-2 text-xs font-semibold text-indigo-200 transition hover:bg-indigo-600/40 hover:text-white">
            <Settings className="h-4 w-4" />
            {showSettingsText && <span>{t.navbar.settings}</span>}
          </button>
        )}

        {!isOffline && user?.serverRole === 'admin' && onOpenAdmin && (
          <button type="button" onClick={onOpenAdmin} title={t.navbar.adminDashboard} aria-label={t.navbar.adminDashboard} className="atelier-icon-btn h-8 w-8 shrink-0 !text-amber-400">
            <Crown className="h-4 w-4" />
          </button>
        )}

        {isOffline ? (
          <button
            type="button"
            onClick={onOpenGateway ?? onOpenServer}
            title={`${t.navbar.offlineBadge} — ${t.server.switchMode}`}
            aria-label={t.navbar.offlineBadge}
            className="mx-1 flex h-7 shrink-0 items-center gap-1 rounded-md border border-cyan-500/40 bg-cyan-500/15 px-2 py-0.5 text-[10px] font-semibold text-cyan-300 transition hover:bg-cyan-500/25"
          >
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-cyan-400" />
            {effectiveWidth >= 700 && <span>{t.navbar.offlineBadge}</span>}
          </button>
        ) : (
          <button
            type="button"
            onClick={onOpenGateway ?? onOpenServer}
            title={onOpenGateway ? t.server.switchMode : t.server.title}
            aria-label={onOpenGateway ? t.server.switchMode : t.server.title}
            className={`mx-1 flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-semibold transition ${
              isConnected
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                : 'border-rose-500/40 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25'
            }`}
          >
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${isConnected ? 'bg-emerald-400' : 'bg-rose-500'}`} />
            {showServerStatusText && <span>{isConnected ? t.navbar.connected : t.navbar.disconnected}</span>}
          </button>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {user && (
          <button type="button" onClick={onOpenProfile} title={t.navbar.userProfile} aria-label={`${formatLocalArtistDisplayName(user.displayName, language)} — ${t.navbar.userProfile}`} className="atelier-icon-btn h-8 shrink-0 gap-1.5 px-1.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-full border text-[10px] font-black"
              style={{ borderColor: getUserColor(user.id).hex, backgroundColor: `${getUserColor(user.id).hex}25`, color: getUserColor(user.id).hex }}>
              {user.avatarUrl ? <img src={user.avatarUrl} alt="" className="h-full w-full object-cover" /> : (formatLocalArtistDisplayName(user.displayName, language) || user.username || '?')[0].toUpperCase()}
            </span>
            {showProfileName && <span className="max-w-[90px] truncate text-xs font-medium">{formatLocalArtistDisplayName(user.displayName, language)}</span>}
            <PainterLevelBadge visible={showLevelBadge} />
          </button>
        )}

        {!isOffline && !isLocalDesktop && (isGuest ? (
          <button type="button" onClick={onOpenAuth} title={t.navbar.loginRegister} aria-label={t.navbar.loginRegister} className="flex h-8 shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-2.5 text-xs font-semibold text-white hover:bg-indigo-500">
            <LogIn className="h-3.5 w-3.5" />{showLoginText && <span>{t.navbar.loginRegister}</span>}
          </button>
        ) : (
          <button type="button" onClick={logout} title={t.navbar.logout} aria-label={t.navbar.logout} className="atelier-icon-btn h-8 w-8 shrink-0 hover:!text-rose-400">
            <LogOut className="h-4 w-4" />
          </button>
        ))}
      </div>
      </div>
    </header>
    <OverlayPresence open={proofSettingsOpen && Boolean(currentCanvas)}>
      <React.Suspense fallback={null}>
        <SoftProofSettingsModal onClose={() => setProofSettingsOpen(false)} />
      </React.Suspense>
    </OverlayPresence>
    <OverlayPresence open={workspaceMenuOpen}>
      <React.Suspense fallback={null}>
        <WorkspacePresetsMenu onClose={() => setWorkspaceMenuOpen(false)} />
      </React.Suspense>
    </OverlayPresence>
    <OverlayPresence open={connectGuideOpen}>
      <React.Suspense fallback={null}>
        <ConnectGuideModal onClose={() => setConnectGuideOpen(false)}
          onOpenHelp={onOpenHelp ? (query) => { setConnectGuideOpen(false); onOpenHelp(query); } : undefined} />
      </React.Suspense>
    </OverlayPresence>
    </>
  );
};
