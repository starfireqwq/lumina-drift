import React, { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { canvasPinRefStore } from './engine/canvasPinRefs';
import { savedSelections } from './engine/savedSelections';
import { canvasSnapshotStore } from './engine/canvasSnapshots';
import { dispatchOpenCanvasSnapshots } from './components/workspace/useM4ToolsBridge';
import { dispatchStartPages } from './services/pageView';
import { replaceLayer } from './utils/replaceLayer';
import { confirm3DExport, export3DKind } from './utils/export3DNotice';
import { removeCanvasFromStack } from './services/projectStacksStore';
import type { GalleryCanvasChange } from './services/galleryContextMenu';
import { toggleGrayscaleView, useGrayscaleView } from './engine/color/grayscaleView';
import { getColorWheelLayout, saveColorWheelLayout, useColorWheelLayout } from './engine/color/colorWheelLayout';
import { BlendMode, CanvasMemberModel, CanvasModel, type CanvasMode, CanvasUnit, CreateCanvasDto, LayerMeta, LayerModel, LayerType, RoomCollabActorRole, clampDpi, getCanvasRoleCapabilities, resolveCurrentShot, shotFoldersOf, shotOfLayer, soloFoldersOf, tidyLayerModels, type AdjustmentKind } from '@atelier/shared';
import { videoOf } from './engine/video/videoLayer';
import { ApiService } from './services/api';
import { ownTilePatchConfirmation, vectorPatch } from './engine/p2p/p2pStarProtocol';
import { OfflineSessionStore } from './services/offlineStore';
import { cloudSyncEngine } from './services/cloudSync/cloudSyncEngine';
import { sessionJournal } from './services/sessionJournal';
import { backupReminder } from './services/backupReminder';
import { webAppStore } from './services/webAppStore';
import { isFixedWebApp, pickable } from './utils/webApp';
import { saferCanvasSize } from './utils/canvasDeviceLimit';
import { detectConstrainedDevice } from './engine/gpuProfile';
import { dispatchMemoryPressure } from './services/performanceSettings';
import { useLayerAttachmentSync } from './hooks/useLayerAttachmentSync';
import type { RecoveredCanvas } from './components/CrashRecoveryModal';
import { restoreImportedFonts } from './services/fontLibrary';
import { detectProjectSaveFormat, isSupportedProjectFileName } from './utils/projectFileFormat';
import { loadCurrentShot } from './services/shotStore';
import { nextIncrementalName } from '../electron/incrementalSave';
import {
  buildAutoSaveFilename,
  getAutoSaveSettings,
  subscribeAutoSaveSettings,
} from './services/autosaveSettings';
import { workspaceRuntimeStore } from './components/workspace/workspaceRuntimeStore';
import { dockActions, PANEL_IDS, useCustomWorkspaces, useDockLayout, workspaceActions } from './components/workspace/dockStore';
import { canvasBusyLock } from './services/canvasBusyLock';
import { useIsCanvasBusyLocked } from './hooks/useCanvasBusyLock';
import { initWindowFullscreen } from './services/windowFullscreen';
import { useAuth } from './context/AuthContext';
import { useI18n } from './context/I18nContext';
import { useSocket } from './context/SocketContext';
import { TopNavbar } from './components/TopNavbar';
import { MemoryNotice } from './components/MemoryNotice';
import { CanvasTabsBar, type CanvasTabsPlacement } from './components/CanvasTabsBar';
import { CanvasBusyOverlay } from './components/CanvasBusyOverlay';
import { P2PRoomStatusBanner } from './components/P2PRoomStatusBanner';
import { UpdateNoticeBanner } from './components/UpdateNoticeBanner';
import { AtelierModal } from './components/AtelierModal';
import { AtelierDialogHost } from './components/AtelierDialogHost';
import { atelierAlert, atelierChoose, atelierConfirm } from './components/atelierDialogStore';
import type { CanvasCommandPaletteBridge, CanvasPluginAccess, CanvasProjectAccess } from './components/CanvasWorkspace';
import { getSharedAutoActionStore, type AutoActionParams } from './engine/ActionRecorder';
import { currentTranslations, type CommandPaletteCoreCommandId } from './locales';
import {
  buildCommandPaletteItems, canOpenCommandPalette, createCommandPaletteMruStore, isCommandPaletteShortcut,
  type CommandPaletteContext, type CommandPaletteItem,
} from './utils/commandPaletteRegistry';
import { filterFitsLayer, getAllFilters, getFilterRegistryVersion, subscribeFilterRegistry } from './utils/filterRegistry';
import { getPlugins, subscribePlugins } from './plugins/pluginStore';
import { getCanvasFullscreen, setCanvasFullscreen, subscribeCanvasFullscreen } from './engine/touchGestures';
import { getLandscapeBars, getSimpleModeActive, subscribeLandscapeBars, subscribeSimpleModeActive } from './components/workspace/touchCanvasPrefs';
import { usePhoneLayout, useTouchTabletLayout } from './components/workspace/dockStore';
import { useShortLandscape } from './components/workspace/touchSidePosition';
import { resolveWorkspaceChromeVisibility, useWorkspaceModeState } from './components/workspace/workspaceModeStore';
import { getPluginLabels } from './plugins/pluginLabels';
import { isModernPluginManifest, resolvePluginName, type PluginManifestModern } from './plugins/pluginApi';
import {
  getV3ActivitySnapshot,
  killAllPluginV3Bridges,
  setV3ConsentRequester,
  subscribeV3Activity,
  type V3ConsentDecision,
  type V3ConsentRequest,
} from './plugins/pluginV3Client';
import { ShortcutManager, type ParsedPluginShortcutId } from './engine/ShortcutManager';
import type { PluginPanelValues } from './components/PluginPanelWindow';
import type { InitialCanvasOptions } from './components/ConnectionGateway';
import { pickGatewaySaveTarget, waitUntil } from './utils/gatewayCloseSave';
import { OverlayPresence } from './components/OverlayPresence';
import { getNextCanvasTitle } from './utils/canvasName';
import { findOpenCanvasByFilePath, projectFileChangedElsewhere, projectFileFingerprint } from './utils/projectOpenGuard';
import { OnboardingTourOverlay } from './components/onboarding/OnboardingTourOverlay';
import { sharedRoomFromLocation } from './utils/serverLinks';
import { recordRecentVisit } from './utils/recentVisits';
import {
  type CanvasTargetContext,
  filterVisibleOfflineCanvases,
  filterVisibleOnlineCanvases,
  isCanvasViewerForUser,
  isLayerDrawableForUser,
  isLocalArtistUser,
  loadClosedOfflineCanvasIds,
  loadClosedOnlineCanvasIds,
  pickBestInitialLayer,
  resolveAutoSelectCanvasId,
  resolveNextCanvasAfterClose,
  resolveTargetCanvasId,
  sanitizeOnlineGuestName,
  saveClosedOfflineCanvasIds,
  saveClosedOnlineCanvasIds,
  shouldCommitCanvasFetch,
  shouldCommitGatewayResolve,
  shouldSkipAutoAssign,
} from './utils/roomJoinGuard';
import type { LayerCanvasItem } from './engine/layerComposite';
import { shouldAutoClipInsertedLayer } from './engine/layerHierarchy';
import { useFolderAccess } from './components/workspace/useFolderAccess';
import { getSoftProofStore } from './engine/color/softProofStore';
import { loadCanvasGrid } from './engine/canvasGrid';
import { loadCanvasRuler } from './engine/canvasRuler';
import { parseP2PShareParams } from './engine/p2p/p2pSignalingClient';
import { setPrefersInviteCode } from './engine/p2p/p2pSettings';
import { P2P_AUTOSAVE_INTERVAL_MS, endedP2PCanvas, isAutoSavedCanvas } from './utils/p2pAutoSave';
// Loaded when first needed: the workspace (Pixi), exports (ag-psd / jszip), time-lapse, settings…
const CanvasWorkspace = lazy(() => import('./components/CanvasWorkspace').then((m) => ({ default: m.CanvasWorkspace })));
const CommandPaletteModal = lazy(() => import('./components/CommandPaletteModal').then((m) => ({ default: m.CommandPaletteModal })));
const TimeLapseModal = lazy(() => import('./components/TimeLapseModal').then((m) => ({ default: m.TimeLapseModal })));
const ExportModal = lazy(() => import('./components/ExportModal').then((m) => ({ default: m.ExportModal })));
const BatchMigrateModal = lazy(() => import('./components/BatchMigrateModal').then((m) => ({ default: m.BatchMigrateModal })));
const BatchAutoActionModal = lazy(() => import('./components/BatchAutoActionModal').then((m) => ({ default: m.BatchAutoActionModal })));
const ServerModal = lazy(() => import('./components/ServerModal').then((m) => ({ default: m.ServerModal })));
const SettingsModal = lazy(() => import('./components/SettingsModal').then((m) => ({ default: m.SettingsModal })));
const AutoSaveRestoreModal = lazy(() => import('./components/AutoSaveRestoreModal').then((m) => ({ default: m.AutoSaveRestoreModal })));
/** Same string as AutoSaveRestoreModal's OPEN_AUTOSAVE_RESTORE_EVENT (kept here so the modal stays lazy) */
const OPEN_AUTOSAVE_RESTORE_EVENT = 'atelier:open-autosave-restore';
const HelpCenter = lazy(() => import('./components/help/HelpCenter').then((m) => ({ default: m.HelpCenter })));
const TimeCapsuleModal = lazy(() => import('./components/TimeCapsuleModal').then((m) => ({ default: m.TimeCapsuleModal })));
const AdminDashboardModal = lazy(() => import('./components/AdminDashboardModal').then((m) => ({ default: m.AdminDashboardModal })));
const UserProfileModal = lazy(() => import('./components/UserProfileModal').then((m) => ({ default: m.UserProfileModal })));
const PluginManager = lazy(() => import('./components/PluginManager').then((m) => ({ default: m.PluginManager })));
const PluginPanelWindow = lazy(() => import('./components/PluginPanelWindow').then((m) => ({ default: m.PluginPanelWindow })));
const PluginV3BridgeModal = lazy(() => import('./components/PluginV3BridgeModal').then((m) => ({ default: m.PluginV3BridgeModal })));
const PluginV3ConsentModal = lazy(() => import('./components/PluginV3ConsentModal').then((m) => ({ default: m.PluginV3ConsentModal })));
const ConnectionGateway = lazy(() => import('./components/ConnectionGateway').then((m) => ({ default: m.ConnectionGateway })));
const AuthModal = lazy(() => import('./components/AuthModal').then((m) => ({ default: m.AuthModal })));
const CreateCanvasModal = lazy(() => import('./components/CreateCanvasModal').then((m) => ({ default: m.CreateCanvasModal })));
const DeleteCanvasConfirmModal = lazy(() => import('./components/DeleteCanvasConfirmModal').then((m) => ({ default: m.DeleteCanvasConfirmModal })));
const CrashRecoveryModal = lazy(() => import('./components/CrashRecoveryModal').then((m) => ({ default: m.CrashRecoveryModal })));
const UnsavedCloseModal = lazy(() => import('./components/UnsavedCloseModal').then((m) => ({ default: m.UnsavedCloseModal })));
const LiveChatDrawer = lazy(() => import('./components/LiveChatDrawer').then((m) => ({ default: m.LiveChatDrawer })));
const RoomFloatingTimer = lazy(() => import('./components/RoomFloatingTimer').then((m) => ({ default: m.RoomFloatingTimer })));
const RoomPollPanel = lazy(() => import('./components/RoomPollPanel').then((m) => ({ default: m.RoomPollPanel })));
const CreateMyLayerModal = lazy(() => import('./components/CreateMyLayerModal').then((m) => ({ default: m.CreateMyLayerModal })));
const RoomPasswordModal = lazy(() => import('./components/RoomPasswordModal').then((m) => ({ default: m.RoomPasswordModal })));
const RoomAccessModal = lazy(() => import('./components/RoomAccessModal').then((m) => ({ default: m.RoomAccessModal })));

const EMPTY_LAYERS: LayerModel[] = [];

const THUMBS_KEY = 'atelier_canvas_thumbs';
const MAX_THUMBS = 40;

const loadThumbs = (): Record<string, string> => {
  try {
    const raw = JSON.parse(localStorage.getItem(THUMBS_KEY) || '{}') as Record<string, string>;
    const cleaned: Record<string, string> = {};
    let dropped = false;
    for (const [id, val] of Object.entries(raw)) {
      if (OfflineSessionStore.isOfflineCanvas(id) || typeof val !== 'string' || !val) {
        dropped = true;
        continue;
      }
      cleaned[id] = val;
    }
    if (dropped) {
      try {
        localStorage.setItem(THUMBS_KEY, JSON.stringify(cleaned));
      } catch {
        // 儲存空間已滿則僅於記憶體過濾
      }
    }
    return cleaned;
  } catch {
    return {};
  }
};

export const App: React.FC = () => {
  useEffect(() => initWindowFullscreen(), []);

  return (
    <>
      <AppContent />
      <AtelierDialogHost />
    </>
  );
};

function readCanvasPaletteState(bridge: CanvasCommandPaletteBridge | null) {
  return bridge ? { ...bridge.getState(), ...bridge.getAvailability() } : null;
}

const AppContent: React.FC = () => {
  const { t, language } = useI18n();
  useEffect(() => { void restoreImportedFonts(); }, []);
  const plugins = useSyncExternalStore(subscribePlugins, getPlugins);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const commandPaletteBridgeRef = useRef<CanvasCommandPaletteBridge | null>(null);
  const registerCommandPaletteBridge = useCallback((bridge: CanvasCommandPaletteBridge | null) => {
    commandPaletteBridgeRef.current = bridge;
  }, []);
  const closeCommandPalette = useCallback(() => setCommandPaletteOpen(false), []);
  const [commandPaletteMruStore] = useState(() => createCommandPaletteMruStore());
  const mruIds = useSyncExternalStore(commandPaletteMruStore.subscribe, commandPaletteMruStore.getIds);
  const autoActionStore = getSharedAutoActionStore();
  const autoActions = useSyncExternalStore(autoActionStore.subscribe, autoActionStore.getSnapshot);
  const dockLayout = useDockLayout();
  const customWorkspaces = useCustomWorkspaces();
  const filterRegistryVersion = useSyncExternalStore(subscribeFilterRegistry, getFilterRegistryVersion);
  const paletteBusyLocked = useIsCanvasBusyLocked();
  const canvasFullscreen = useSyncExternalStore(subscribeCanvasFullscreen, getCanvasFullscreen, getCanvasFullscreen);
  // Touch canvas Simple Mode (v1.6.0 Phase 2.3) folds the app bars away too
  const simpleModeActive = useSyncExternalStore(subscribeSimpleModeActive, getSimpleModeActive, getSimpleModeActive);
  const workspaceModeState = useWorkspaceModeState();
  const appIsPhone = usePhoneLayout();
  const appIsTouchTablet = useTouchTabletLayout();
  const appShortLandscape = useShortLandscape();
  const landscapeBars = useSyncExternalStore(subscribeLandscapeBars, getLandscapeBars, getLandscapeBars);
  const appChrome = resolveWorkspaceChromeVisibility({
    mode: workspaceModeState.mode,
    canvasFullscreen,
    simpleModeActive,
    isPhone: appIsPhone,
    isTouchTablet: appIsTouchTablet,
    desktopMinimal: workspaceModeState.desktopMinimal,
    edgeToEdgeCanvas: workspaceModeState.edgeToEdgeCanvas,
    barsFolded: appShortLandscape && !landscapeBars,
  });
  const showTopMenuBar = appChrome.showTopMenuBar;
  const showCanvasTabs = appChrome.showCanvasTabs;
  useEffect(() => {
    if (!canvasFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCanvasFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canvasFullscreen]);
  const [isPluginManagerOpen, setIsPluginManagerOpen] = useState(false);
  const [isPluginV3ConsoleOpen, setIsPluginV3ConsoleOpen] = useState(false);
  const [v3ConsentQueue, setV3ConsentQueue] = useState<
    Array<{ request: V3ConsentRequest; resolve: (decision: V3ConsentDecision) => void }>
  >([]);
  const [v3Activity, setV3Activity] = useState(() => getV3ActivitySnapshot());

  useEffect(() => {
    setV3ConsentRequester(
      (request) =>
        new Promise<V3ConsentDecision>((resolve) => {
          setV3ConsentQueue((prev) => [...prev, { request, resolve }]);
        }),
    );
    const unsubActivity = subscribeV3Activity(() => {
      setV3Activity(getV3ActivitySnapshot());
    });
    return () => {
      setV3ConsentRequester(null);
      unsubActivity();
    };
  }, []);
  const [openPluginPanels, setOpenPluginPanels] = useState<string[]>([]);
  const [activePluginToolKey, setActivePluginToolKey] = useState<string | null>(null);
  const [slowPluginCommand, setSlowPluginCommand] = useState<string | null>(null);
  const pluginCmdAbortRef = useRef<AbortController | null>(null);
  const pluginAccessRef = useRef<CanvasPluginAccess | null>(null);
  const registerPluginAccess = useCallback((access: CanvasPluginAccess | null) => {
    pluginAccessRef.current = access;
  }, []);
  const runningPlugin = useRef(false);

  // Keep ShortcutManager synchronized with enabled plugins and current language
  useEffect(() => {
    ShortcutManager.getInstance().syncPluginShortcuts(plugins, language);
  }, [plugins, language]);

  // Automatically close any open plugin panels whose plugin was disabled or removed
  useEffect(() => {
    const validKeys = new Set<string>();
    for (const { manifest, enabled } of plugins) {
      if (!enabled || !isModernPluginManifest(manifest) || !manifest.permissions.includes('ui:panel')) continue;
      for (const panel of manifest.panels) {
        validKeys.add(`${manifest.id}:${panel.id}`);
      }
    }
    setOpenPluginPanels((prev) => {
      const filtered = prev.filter((k) => validKeys.has(k));
      return filtered.length === prev.length ? prev : filtered;
    });
  }, [plugins]);
  const { isGuest, user, isLoading: authLoading } = useAuth();
  const {
    activeCanvasId,
    joinCanvas,
    getActiveCanvasId,
    clearActiveCanvas,
    members,
    offlineMembers,
    releaseLayer,
    claimLayer,
    transferLayer,
    reorderLayer,
    reorderLayersList,
    layerUpdateEvent,
    layersSyncEvent,
    canvasResizedEvent,
    canvasCreatedEvent,
    canvasUpdatedEvent,
    canvasDeletedEvent,
    reconnectServer,
    flushCanvasWrites,
    roomAccessError,
    myKnockPending,
    myKnockRejectedCanvasId,
    roomKickedEvent,
    clearRoomKickedEvent,
    unlockRoom,
    chatMessages,
    p2pStarSession,
    p2pRoom,
    enqueueP2PRemoteOp,
    emitP2PRemoteCursor,
    emitP2PRemotePreviewDab,
    emitP2PLayersSync,
    roomTimer,
    roomPoll,
  } = useSocket();
  const folderAccess = useFolderAccess(activeCanvasId, user?.id, !isGuest && !authLoading,
    p2pRoom.active && p2pRoom.canvasId === activeCanvasId ? p2pStarSession.getLocalUserId() : null);

  const handleUseInviteCode = () => {
    setPrefersInviteCode(true);
    // The start screen has the room panel on it already
    void p2pStarSession.leaveRoom().then(() => { if (!showGateway) setIsServerModalOpen(true); });
  };

  // Connection & Host Mode Gateway Portal
  const [enteredWithInvite] = useState(() => Boolean(sharedRoomFromLocation() ||
    parseP2PShareParams(window.location.search) || /[?&](room|canvas|canvasId|invite|p2p)=/.test(window.location.search)));
  const [showGateway, setShowGateway] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    if (parseP2PShareParams(window.location.search)) return true;
    const hasDesktopHost = Boolean((window as any).atelierDesktop?.server);
    const resolved = localStorage.getItem(hasDesktopHost ? 'atelier_gateway_skip_on_launch' : 'atelier_gateway_resolved');
    const enteredViaPortal = typeof sessionStorage !== 'undefined' && sessionStorage.getItem('atelier_portal_entered') === '1';
    return !resolved && !sharedRoomFromLocation() && !enteredViaPortal;
  });
  const [returnToLobby, setReturnToLobby] = useState(false);
  const lastKick = useRef<typeof roomKickedEvent>(null);
  useEffect(() => {
    if (!roomKickedEvent || lastKick.current === roomKickedEvent) return;
    lastKick.current = roomKickedEvent;
    void atelierAlert(roomKickedEvent.message || t.publicLobby.roomKickedDefaultDesc, {
      title: t.publicLobby.roomKickedTitle, tone: 'danger',
    });
    clearRoomKickedEvent();
  }, [roomKickedEvent, clearRoomKickedEvent, t.publicLobby]);

  const returningToGateway = useRef(false);
  const importingLumina = useRef(false);
  // The canvas picked on the gateway. The list fetched as the gateway closes opens it directly,
  // instead of joining the list's first (or the last opened) canvas on the way there.
  const gatewayCanvasRef = useRef<string | null>(null);
  // True while ANY gateway transition (pick room / resume / create / offline) is settling, so
  // background fetchCanvases and auto-select effects cannot clobber the chosen room.
  const gatewayResolvingRef = useRef(false);
  const gatewayResolveSeqRef = useRef(0);
  const gatewayTimerRef = useRef<number | null>(null);
  const fetchCanvasesSeqRef = useRef(0);

  useEffect(() => () => {
    if (gatewayTimerRef.current !== null) {
      window.clearTimeout(gatewayTimerRef.current);
      gatewayTimerRef.current = null;
    }
  }, []);

  // The mode picker is only reachable where solo mode is allowed (local app or a localhost page).
  // Without it, the logo, the 切換模式 menu item and the ServerModal button are not rendered.
  const openGateway = OfflineSessionStore.canUseOfflineMode() ? () => {
    if (importingLumina.current) return;
    const leavingId = canvasIdRef.current;
    if (leavingId && OfflineSessionStore.isOfflineCanvas(leavingId)) {
      const access = projectAccessRef.current;
      if (access?.renderPreviewDataUrl) {
        void access.renderPreviewDataUrl(480).then((url) => {
          if (url) {
            handleCanvasThumbnail(leavingId, url);
            void OfflineSessionStore.flushPendingWrites();
          }
        }).catch(() => {});
      } else {
        void OfflineSessionStore.flushPendingWrites().catch(() => {});
      }
    }
    if (gatewayTimerRef.current !== null) {
      window.clearTimeout(gatewayTimerRef.current);
      gatewayTimerRef.current = null;
    }
    gatewayResolveSeqRef.current += 1;
    gatewayResolvingRef.current = false;
    gatewayCanvasRef.current = null;
    returningToGateway.current = true;
    setShowGateway(true);
  } : undefined;

  const [canvases, setCanvases] = useState<CanvasModel[]>([]);
  const canvasesRef = useRef(canvases);
  canvasesRef.current = canvases;
  const openedProjectPathByCanvasIdRef = useRef<Map<string, string>>(new Map());
  const [wrapAroundEnabled, setWrapAroundEnabled] = useState(false);
  const grayscaleView = useGrayscaleView();
  const colorWheelGray = useColorWheelLayout().grayscale;
  const toggleWrapAround = useCallback(() => setWrapAroundEnabled((enabled) => !enabled), []);
  const canvasIdRef = useRef(activeCanvasId);
  const layerRequestRef = useRef(0);
  // `${canvasId}:${userId}` already given a layer on opening (or refused one) in this tab
  const autoLayerTriedRef = useRef(new Set<string>());
  canvasIdRef.current = activeCanvasId;
  const [layerState, setLayerState] = useState<{ canvasId: string | null; items: LayerModel[] }>({
    canvasId: null,
    items: EMPTY_LAYERS,
  });
  const layers = layerState.canvasId === activeCanvasId ? layerState.items : EMPTY_LAYERS;
  const currentCanvasHasShots = useMemo(() => shotFoldersOf(layers).length > 0, [layers]);
  const hasSoloFolders = useMemo(() => soloFoldersOf(layers).length > 0, [layers]);
  const layersRef = useRef<LayerModel[]>(layers);
  layersRef.current = layers;
  const closedOfflineTabsRef = useRef<Set<string>>(loadClosedOfflineCanvasIds());
  const closingOfflineTabsRef = useRef(new Set<string>());
  const [canvasForAccessModal, setCanvasForAccessModal] = useState<CanvasModel | null>(null);
  const uncloseOfflineCanvas = useCallback((canvasId: string | null | undefined) => {
    if (!canvasId || !canvasId.startsWith('local_')) return;
    if (closedOfflineTabsRef.current.delete(canvasId)) {
      saveClosedOfflineCanvasIds(closedOfflineTabsRef.current);
    }
  }, []);
  const uncloseOnlineCanvas = useCallback((canvasId: string | null | undefined, origin = ApiService.getServerOrigin()) => {
    if (!canvasId || canvasId.startsWith('local_')) return;
    const closed = loadClosedOnlineCanvasIds(origin);
    if (closed.delete(canvasId)) {
      saveClosedOnlineCanvasIds(origin, closed);
    }
  }, []);
  const recordLayerCreationRef = useRef<((created: LayerModel) => void) | null>(null);
  const registerRecordLayerCreation = useCallback((fn: ((created: LayerModel) => void) | null) => {
    recordLayerCreationRef.current = fn;
  }, []);
  const [settledLayerListId, setSettledLayerListId] = useState<string | null>(null);
  useLayoutEffect(() => {
    setLayerState({ canvasId: activeCanvasId, items: EMPTY_LAYERS });
    setSettledLayerListId(null);
  }, [activeCanvasId]);
  const setLayers = useCallback((update: React.SetStateAction<LayerModel[]>) => {
    setLayerState((previous) => {
      if (canvasIdRef.current !== activeCanvasId) return previous;
      const current = previous.canvasId === activeCanvasId ? previous.items : EMPTY_LAYERS;
      return { canvasId: activeCanvasId, items: typeof update === 'function' ? update(current) : update };
    });
  }, [activeCanvasId]);
  const [activeLayerId, setActiveLayerId] = useState<string | null>(null);
  const activeLayerIdRef = useRef(activeLayerId);
  activeLayerIdRef.current = activeLayerId;

  // Canvas previews for the bottom switcher (kept per device)
  const [canvasThumbs, setCanvasThumbs] = useState<Record<string, string>>(loadThumbs);
  const handleCanvasThumbnail = useCallback((canvasId: string, dataUrl: string) => {
    const offline = OfflineSessionStore.isOfflineCanvas(canvasId);
    if (offline) OfflineSessionStore.saveThumbnail(canvasId, dataUrl);
    setCanvasThumbs((prev) => {
      const { [canvasId]: _old, ...rest } = prev;
      const entries = Object.entries({ ...rest, [canvasId]: dataUrl }).slice(-MAX_THUMBS);
      const next = Object.fromEntries(entries);
      try {
        if (!offline) localStorage.setItem(THUMBS_KEY, JSON.stringify(next));
      } catch {
        // quota full: previews just are not remembered
      }
      return next;
    });
  }, []);
  const handleOfflineGalleryChange = (change: GalleryCanvasChange) => {
    if ('added' in change) {
      if (OfflineSessionStore.isOfflineMode()) {
        const canvas = change.added;
        setCanvases((prev) => prev.some(({ id }) => id === canvas.id) ? prev : [...prev, canvas]);
      }
      return;
    }
    const id = change.removed;
    openedProjectPathByCanvasIdRef.current.delete(id);
    uncloseOfflineCanvas(id);
    setCanvasThumbs(({ [id]: _removed, ...rest }) => rest);
    setCanvases((prev) => prev.filter((canvas) => canvas.id !== id));
  };
  const [tabsExpanded, setTabsExpanded] = useState<boolean>(() => localStorage.getItem('atelier_tabs_expanded') === 'true');
  const [tabsPlacement, setTabsPlacement] = useState<CanvasTabsPlacement>(() =>
    localStorage.getItem('atelier_tabs_placement') === 'top' ? 'top' : 'bottom');
  const moveCanvasTabs = (placement: CanvasTabsPlacement) => {
    setTabsPlacement(placement);
    localStorage.setItem('atelier_tabs_placement', placement);
  };
  const toggleTabsExpanded = () => {
    setTabsExpanded((v) => {
      localStorage.setItem('atelier_tabs_expanded', String(!v));
      return !v;
    });
  };

  // Modals state
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const pendingServerLogin = useRef<string | null>(null);
  useEffect(() => {
    if (authLoading || showGateway || !pendingServerLogin.current) return;
    const origin = pendingServerLogin.current;
    pendingServerLogin.current = null;
    if (origin === ApiService.getServerOrigin() && isGuest) setIsAuthModalOpen(true);
  }, [authLoading, isGuest, showGateway, user?.id]);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [isReplayModalOpen, setIsReplayModalOpen] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [batchMigrateOpen, setBatchMigrateOpen] = useState(false);
  const [batchAutoActionState, setBatchAutoActionState] = useState<{
    open: boolean;
    actionId?: string;
    mode?: 'layers' | 'files';
    canvasId?: string;
    selection?: ReturnType<CanvasCommandPaletteBridge['getBatchLayerTargets']>;
  }>({ open: false });
  const [isCapsuleModalOpen, setIsCapsuleModalOpen] = useState(false);
  /** Just opened from a file with an animation in it: the canvas shows its timeline */
  const [animatedFileId, setAnimatedFileId] = useState<string | null>(null);
  const [clipVideos, setClipVideos] = useState<import('./components/workspace/useClipLinkedVideos').PendingClipVideos | null>(null);
  const [isServerModalOpen, setIsServerModalOpen] = useState(false);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [isAutoSaveRestoreOpen, setIsAutoSaveRestoreOpen] = useState(false);
  useEffect(() => {
    const open = () => {
      setIsSettingsModalOpen(false);
      setIsAutoSaveRestoreOpen(true);
    };
    window.addEventListener(OPEN_AUTOSAVE_RESTORE_EVENT, open);
    return () => window.removeEventListener(OPEN_AUTOSAVE_RESTORE_EVENT, open);
  }, []);
  const [settingsTab, setSettingsTab] = useState<string | undefined>(undefined);
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  // What the help centre opens searched for (the connect guide's "full help" link)
  const [helpQuery, setHelpQuery] = useState('');
  // F1 opens the help centre from anywhere (and keeps the browser's own help page closed)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'F1') return;
      e.preventDefault();
      setIsHelpOpen((open) => !open);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const [isAdminDashboardOpen, setIsAdminDashboardOpen] = useState(false);
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [isRoomTimerOpen, setIsRoomTimerOpen] = useState(false);
  const [isRoomPollOpen, setIsRoomPollOpen] = useState(false);
  const [hasOpenedChat, setHasOpenedChat] = useState(false);
  useEffect(() => {
    if (isChatOpen) setHasOpenedChat(true);
  }, [isChatOpen]);
  const [lastReadChatId, setLastReadChatId] = useState<string | null>(null);
  const ownChatUserId = user?.id || 'guest';
  const latestIncomingChatId = chatMessages.reduce<string | null>(
    (latest, message) => message.userId === ownChatUserId ? latest : message.id, null);
  useLayoutEffect(() => {
    if (isChatOpen && !showGateway) setLastReadChatId(latestIncomingChatId);
  }, [isChatOpen, showGateway, latestIncomingChatId]);
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  const [isCreateMyLayerModalOpen, setIsCreateMyLayerModalOpen] = useState(false);
  const [canvasToDelete, setCanvasToDelete] = useState<CanvasModel | null>(null);
  const [resizeRequest, setResizeRequest] = useState(0);
  const [importImagesRequest, setImportImagesRequest] = useState<{ files: File[]; id: number } | null>(null);

  // Layer canvas extraction callback for export
  const projectCanvas = (model: CanvasModel, access: CanvasProjectAccess) =>
    model.canvasMode === 'infinite' && access.canvasId === model.id && access.getInfiniteExportFrame
      ? { ...model, exportFrame: access.getInfiniteExportFrame() } : model;
  const projectAccessRef = useRef<CanvasProjectAccess | null>(null);
  const registerProjectAccess = useCallback((access: CanvasProjectAccess | null) => {
    projectAccessRef.current = access;
  }, []);
  const savingProjectRef = useRef<Promise<boolean> | null>(null);
  /** Canvas and format whose painter already knows its 3D layers become pictures there */
  const told3DRef = useRef(new Set<string>());
  const asking3DRef = useRef<Promise<boolean> | null>(null);
  const autoSavingRef = useRef(false);
  const autoSaveSettings = useSyncExternalStore(
    subscribeAutoSaveSettings,
    getAutoSaveSettings,
    getAutoSaveSettings
  );
  const dirtyRevRef = useRef<Map<string, number>>(new Map());
  const savedRevRef = useRef<Map<string, number>>(new Map());
  const autoSavedRevRef = useRef<Map<string, number>>(new Map());
  const handleUpdateCanvasBgColorRef = useRef<(canvasId: string, color: string) => Promise<void>>(async () => {});
  const p2pRoomActiveRef = useRef<boolean>(p2pRoom.active);
  p2pRoomActiveRef.current = p2pRoom.active;
  const p2pCanvasId = p2pRoom.active ? p2pRoom.canvasId : null;
  const p2pCanvasIdRef = useRef<string | null>(p2pCanvasId);
  p2pCanvasIdRef.current = p2pCanvasId;
  // Server rooms and the live P2P room save on their own: no "*" and no save prompt on close
  const isServerAutoSavedCanvas = useCallback((canvasId: string | null | undefined): boolean => isAutoSavedCanvas(canvasId, {
    offlineMode: OfflineSessionStore.isOfflineMode(),
    isOfflineCanvas: (id) => OfflineSessionStore.isOfflineCanvas(id),
    p2pCanvasId: p2pCanvasIdRef.current,
  }), []);
  const [dirtyCanvasIds, setDirtyCanvasIds] = useState<Set<string>>(() => new Set());
  const markCanvasDirty = useCallback((canvasId: string | null | undefined) => {
    if (!canvasId || isServerAutoSavedCanvas(canvasId)) return;
    const nextRev = (dirtyRevRef.current.get(canvasId) ?? 0) + 1;
    dirtyRevRef.current.set(canvasId, nextRev);
    setDirtyCanvasIds((prev) => {
      if (prev.has(canvasId)) return prev;
      const next = new Set(prev);
      next.add(canvasId);
      return next;
    });
  }, [isServerAutoSavedCanvas]);
  const markCanvasClean = useCallback((canvasId: string | null | undefined, upToRev?: number) => {
    if (!canvasId) return;
    const currentRev = dirtyRevRef.current.get(canvasId) ?? 0;
    const targetRev = upToRev === undefined ? currentRev : Math.min(currentRev, upToRev);
    savedRevRef.current.set(canvasId, Math.max(savedRevRef.current.get(canvasId) ?? 0, targetRev));
    autoSavedRevRef.current.set(canvasId, Math.max(autoSavedRevRef.current.get(canvasId) ?? 0, targetRev));
    if (currentRev <= (savedRevRef.current.get(canvasId) ?? 0)) {
      setDirtyCanvasIds((prev) => {
        if (!prev.has(canvasId)) return prev;
        const next = new Set(prev);
        next.delete(canvasId);
        return next;
      });
    }
  }, []);
  const isCanvasDirty = useCallback((canvasId: string | null | undefined): boolean => {
    if (!canvasId || isServerAutoSavedCanvas(canvasId)) return false;
    return (dirtyRevRef.current.get(canvasId) ?? 0) > (savedRevRef.current.get(canvasId) ?? 0);
  }, [isServerAutoSavedCanvas]);
  const [unsavedClosePrompt, setUnsavedClosePrompt] = useState<{
    titles: string[];
    saving: boolean;
    resolve: (decision: 'close' | 'cancel') => void;
  } | null>(null);
  const [storageInfo, setStorageInfo] = useState<{ desktopFolder?: string; autosaveDir?: string } | null>(null);
  const luminaInputRef = useRef<HTMLInputElement>(null);
  const [projectStatusMsg, setProjectStatusMsg] = useState<string | null>(null);
  const projectToastTimeout = useRef<number | null>(null);
  const showProjectToast = useCallback((msg: string | null, persistent = false) => {
    if (projectToastTimeout.current !== null) window.clearTimeout(projectToastTimeout.current);
    projectToastTimeout.current = null;
    setProjectStatusMsg(msg);
    if (msg === null || persistent) return;
    projectToastTimeout.current = window.setTimeout(() => {
      projectToastTimeout.current = null;
      setProjectStatusMsg(null);
    }, 3200);
  }, []);
  useEffect(() => () => {
    if (projectToastTimeout.current !== null) window.clearTimeout(projectToastTimeout.current);
  }, []);
  const bakeScreentoneRef = useRef<
    | ((layerId: string, params: { density: number; angleRad: number; dotScale: number }) => void)
    | null
  >(null);

  const getCanvasTargetContext = (): CanvasTargetContext => ({
    serverOrigin: ApiService.getServerOrigin(),
    isOfflineMode: OfflineSessionStore.isOfflineMode(),
  });

  // Load all available canvases on boot or user change
  const fetchCanvases = async () => {
    if (gatewayResolvingRef.current) return;
    const requestSeq = ++fetchCanvasesSeqRef.current;
    const requestTarget = getCanvasTargetContext();
    const canCommit = () =>
      shouldCommitCanvasFetch({
        requestSeq,
        latestSeq: fetchCanvasesSeqRef.current,
        requestTarget,
        currentTarget: getCanvasTargetContext(),
        gatewayResolving: gatewayResolvingRef.current,
      });
    try {
      const rawList = await ApiService.listCanvases();
      if (!canCommit()) return;
      const picked = gatewayCanvasRef.current;
      gatewayCanvasRef.current = null;
      let list = rawList;
      if (requestTarget.isOfflineMode) {
        if (picked) uncloseOfflineCanvas(picked);
        list = filterVisibleOfflineCanvases(rawList, closedOfflineTabsRef.current);
        if (list.length === 0 && rawList.length > 0) {
          const fallback = [...rawList].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0];
          uncloseOfflineCanvas(fallback.id);
          list = [fallback];
        }
      } else {
        const sharedId = sharedRoomFromLocation();
        if (picked) uncloseOnlineCanvas(picked, requestTarget.serverOrigin);
        if (sharedId) uncloseOnlineCanvas(sharedId, requestTarget.serverOrigin);
        const closedOnline = loadClosedOnlineCanvasIds(requestTarget.serverOrigin);
        list = filterVisibleOnlineCanvases(rawList, closedOnline);
      }
      setCanvases(list);

      // The socket starts in the linked room. Fall back to the last canvas if the room is gone.
      if (list.length > 0) {
        const savedCanvasId = typeof window !== 'undefined' ? localStorage.getItem('atelier_active_canvas_id') : null;
        const targetId = resolveTargetCanvasId({
          canvases: list,
          pendingGatewayCanvasId: picked,
          liveActiveCanvasId: getActiveCanvasId(),
          sharedRoomId: requestTarget.isOfflineMode ? null : sharedRoomFromLocation(),
          savedCanvasId,
        });
        if (targetId) joinCanvas(targetId);
      } else if (!requestTarget.isOfflineMode && rawList.length > 0) {
        // User explicitly closed all server room tabs (e.g. default welcome room): do not force-reopen them
        clearActiveCanvas();
        returningToGateway.current = true;
        setShowGateway(true);
      } else if (!isGuest && !(!requestTarget.isOfflineMode && isLocalArtistUser(user))) {
        try {
          const res = await ApiService.createCanvas({
            title: '🎨 流光畫室 1',
            width: 2048,
            height: 2048,
          });
          if (!canCommit()) return;
          uncloseOnlineCanvas(res.canvas.id, requestTarget.serverOrigin);
          setCanvases([res.canvas]);
          joinCanvas(res.canvas.id);
        } catch (e) {
          console.error('Failed to auto-create initial canvas:', e);
        }
      }
    } catch (err) {
      console.error('Failed to load canvases:', err);
    }
  };

  const handleGatewayResolve = async (
    targetServerUrl: string,
    _nickname?: string,
    canvasOptions?: InitialCanvasOptions
  ) => {
    if (gatewayTimerRef.current !== null) {
      window.clearTimeout(gatewayTimerRef.current);
      gatewayTimerRef.current = null;
    }
    setReturnToLobby(false);
    setPromptHiddenFor(null);
    const resolveSeq = ++gatewayResolveSeqRef.current;
    fetchCanvasesSeqRef.current += 1;
    gatewayCanvasRef.current = canvasOptions?.canvasId ?? null;
    gatewayResolvingRef.current = true;
    const finishResolve = () => {
      if (resolveSeq === gatewayResolveSeqRef.current) {
        gatewayResolvingRef.current = false;
      }
    };

    if ((targetServerUrl === 'offline' || canvasOptions?.offline) && OfflineSessionStore.canUseOfflineMode()) {
      const wasOnline = !OfflineSessionStore.isOfflineMode();
      const liveId = getActiveCanvasId();
      if (wasOnline || !liveId || !OfflineSessionStore.isOfflineCanvas(liveId) || Boolean(!canvasOptions?.canvasId && canvasOptions?.title)) {
        clearActiveCanvas();
      }
      OfflineSessionStore.setSessionMode('offline');
      reconnectServer('offline');
      const requestTarget = getCanvasTargetContext();
      const stillCurrent = () =>
        shouldCommitGatewayResolve({
          resolveSeq,
          latestResolveSeq: gatewayResolveSeqRef.current,
          requestTarget,
          currentTarget: getCanvasTargetContext(),
        });
      setShowGateway(false);
      try {
        if (canvasOptions?.title) {
          const res = await OfflineSessionStore.createCanvas({
            title: canvasOptions.title,
            width: canvasOptions.width || 2048,
            height: canvasOptions.height || 2048,
          });
          uncloseOfflineCanvas(res.canvas.id);
          const allOffline = await OfflineSessionStore.listCanvases();
          const list = filterVisibleOfflineCanvases(allOffline, closedOfflineTabsRef.current);
          if (!stillCurrent()) return;
          gatewayCanvasRef.current = null;
          setCanvases(list);
          joinCanvas(res.canvas.id);
          return;
        }
        if (canvasOptions?.canvasId) {
          uncloseOfflineCanvas(canvasOptions.canvasId);
        }
        const allOffline = await OfflineSessionStore.listCanvases();
        if (!stillCurrent()) return;
        let list = filterVisibleOfflineCanvases(allOffline, closedOfflineTabsRef.current);
        if (list.length === 0 && allOffline.length > 0) {
          const fallback = [...allOffline].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0];
          uncloseOfflineCanvas(fallback.id);
          list = [fallback];
        }
        setCanvases(list);
        const savedCanvasId = typeof window !== 'undefined' ? localStorage.getItem('atelier_active_canvas_id') : null;
        const targetId = resolveTargetCanvasId({
          canvases: list,
          pendingGatewayCanvasId: canvasOptions?.canvasId ?? null,
          liveActiveCanvasId: getActiveCanvasId(),
          sharedRoomId: null,
          savedCanvasId,
        });
        gatewayCanvasRef.current = null;
        if (targetId) joinCanvas(targetId);
      } catch (err) {
        console.error('Failed to initialize offline canvas:', err);
      } finally {
        finishResolve();
      }
      return;
    }

    const previous = ApiService.getServerOrigin();
    const wasOffline = OfflineSessionStore.isOfflineMode();
    const nextOrigin = ApiService.getServerOrigin(targetServerUrl);
    if (nextOrigin !== previous || wasOffline) {
      setCanvases([]);
      clearActiveCanvas();
    } else if ((!canvasOptions?.canvasId && canvasOptions?.title) || (canvasOptions?.canvasId && canvasOptions.canvasId !== getActiveCanvasId())) {
      clearActiveCanvas();
    }
    reconnectServer(targetServerUrl);
    const origin = ApiService.getServerOrigin();
    const requestTarget = getCanvasTargetContext();
    const stillCurrent = () =>
      shouldCommitGatewayResolve({
        resolveSeq,
        latestResolveSeq: gatewayResolveSeqRef.current,
        requestTarget,
        currentTarget: getCanvasTargetContext(),
      });
    if (origin !== previous && !canvasOptions?.title) {
      pendingServerLogin.current = origin;
    }
    setShowGateway(false);
    // Transition and fetch canvases from target server while gatewayResolvingRef guards against races
    gatewayTimerRef.current = window.setTimeout(async () => {
      gatewayTimerRef.current = null;
      const opts = canvasOptions;
      if (!stillCurrent()) {
        finishResolve();
        return;
      }
      let resolvedRoom = false;
      try {
        if (opts?.openLogin) setIsAuthModalOpen(true);
        if (opts?.canvasId) {
          if (opts.password) {
            const { canvasId, password } = opts;
            ApiService.setRoomPassword(canvasId, password);
            setUnlockedRooms(prev => new Set(prev).add(canvasId));
            if (user && !isGuest && !isLocalArtistUser(user)) {
              await ApiService.joinCanvas({ canvasId, roomPassword: password }).catch(() => {});
              if (!stillCurrent()) return;
            }
          }
          uncloseOnlineCanvas(opts.canvasId, requestTarget.serverOrigin);
          const rawList = await ApiService.listCanvases();
          if (!stillCurrent()) return;
          const list = filterVisibleOnlineCanvases(rawList, loadClosedOnlineCanvasIds(requestTarget.serverOrigin));
          if (!rawList.some(c => c.id === opts.canvasId)) {
            const detail = await ApiService.getCanvas(opts.canvasId);
            if (!stillCurrent()) return;
            list.push(detail.canvas);
          }
          setCanvases(list);
          const savedCanvasId = typeof window !== 'undefined' ? localStorage.getItem('atelier_active_canvas_id') : null;
          const targetId = resolveTargetCanvasId({
            canvases: list,
            pendingGatewayCanvasId: opts.canvasId,
            liveActiveCanvasId: getActiveCanvasId(),
            sharedRoomId: sharedRoomFromLocation(),
            savedCanvasId,
          });
          gatewayCanvasRef.current = null;
          if (targetId) {
            joinCanvas(targetId);
            resolvedRoom = true;
          }
        } else if (opts?.title) {
          // 建立新房間 / 建立畫布組房間 is explicit now (the name starts empty), so it always makes a new room and promotes the creator to room owner/admin
          const rawList = await ApiService.listCanvases();
          if (!stillCurrent()) return;
          const res = await ApiService.createCanvas({
            title: opts.title,
            width: opts.width || 2048,
            height: opts.height || 2048,
            roomPassword: opts.password,
            visibility: opts.visibility,
            tags: opts.tags,
            maxMembers: opts.maxMembers,
            defaultGuestRole: opts.defaultGuestRole,
            requireApproval: opts.requireApproval,
            newGroupTitle: opts.newGroupTitle,
          });
          if (opts.password && res.canvas?.id) {
            ApiService.setRoomPassword(res.canvas.id, opts.password);
          }
          if (!stillCurrent()) return;
          uncloseOnlineCanvas(res.canvas.id, requestTarget.serverOrigin);
          const list = filterVisibleOnlineCanvases(rawList, loadClosedOnlineCanvasIds(requestTarget.serverOrigin));
          gatewayCanvasRef.current = null;
          setCanvases(list.some((c) => c.id === res.canvas.id) ? list : [...list, res.canvas]);
          joinCanvas(res.canvas.id);
          resolvedRoom = true;
        }
      } catch (err: any) {
        if (opts?.canvasId && stillCurrent()) {
          gatewayCanvasRef.current = null;
          setShowGateway(true);
          void atelierAlert(t.publicLobby.loadFailed, { tone: 'danger' });
          return;
        }
        if (opts?.title) void atelierAlert(err?.message || '建立房間失敗', { tone: 'danger' });
      } finally {
        finishResolve();
      }
      if (!resolvedRoom && stillCurrent() && !authLoading) {
        void fetchCanvases();
      }
    }, 150);
  };

  useEffect(() => {
    if (!showGateway && !authLoading && !gatewayResolvingRef.current) {
      fetchCanvases();
    }
  }, [user?.id, showGateway, authLoading]);

  // Ensure valid canvas is auto-selected when canvases load
  useEffect(() => {
    if (importingLumina.current) return;
    const savedCanvasId = typeof window !== 'undefined' ? localStorage.getItem('atelier_active_canvas_id') : null;
    const fallbackId = resolveAutoSelectCanvasId({
      showGateway,
      gatewayResolving: gatewayResolvingRef.current,
      canvases,
      activeCanvasId,
      pendingGatewayCanvasId: gatewayCanvasRef.current,
      sharedRoomId: OfflineSessionStore.isOfflineMode() ? null : sharedRoomFromLocation(),
      savedCanvasId,
    });
    if (fallbackId) {
      joinCanvas(fallbackId);
    }
  }, [canvases, activeCanvasId, showGateway]);

  const currentCanvas = canvases.find((c) => c.id === activeCanvasId) || null;
  useLayerAttachmentSync({
    canvasId: activeCanvasId,
    layers,
    source: p2pRoom.active ? 'p2p' : activeCanvasId && !OfflineSessionStore.isOfflineCanvas(activeCanvasId) ? 'server' : 'device',
    askPainter: (hash) => p2pStarSession.requestAttachment(hash),
    onServerFull: () => showProjectToast(t.toolsM6.attachmentsFull),
  });
  const roomCollabActorRole = useMemo<RoomCollabActorRole | null>(() => {
    if (!currentCanvas) return null;
    const myMember = members.find((m) => m.userId === user?.id);
    const canvasRole = myMember && 'canvasRole' in myMember ? myMember.canvasRole : undefined;
    return {
      serverRole: user?.serverRole ?? null,
      canvasRole: canvasRole ?? (currentCanvas.ownerId === user?.id ? 'owner' : null),
      isCanvasOwner: Boolean(user?.id && currentCanvas.ownerId === user.id),
      isGuest,
    };
  }, [currentCanvas, members, user?.id, user?.serverRole, isGuest]);

  const seenPollIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!roomPoll) return;
    if (roomPoll.status === 'open' && seenPollIdRef.current !== roomPoll.id) {
      seenPollIdRef.current = roomPoll.id;
      if (roomPoll.createdBy.userId !== user?.id) {
        setIsRoomPollOpen(true);
      }
    }
  }, [roomPoll, user?.id]);

  /* ---------- Password rooms ---------- */
  const [memberOf, setMemberOf] = useState<Record<string, boolean>>({});
  const [unlockedRooms, setUnlockedRooms] = useState<Set<string>>(() => new Set());
  const canBypassPassword = Boolean(currentCanvas && user && (user.serverRole === 'admin' || currentCanvas.ownerId === user.id));
  useEffect(() => {
    const canvas = currentCanvas;
    const restricted = Boolean(canvas && (canvas.hasPassword || canvas.accessMode === 'whitelist'));
    if (!restricted || !canvas || isGuest || canBypassPassword || memberOf[canvas.id] !== undefined) return;
    let cancelled = false;
    ApiService.getCanvas(canvas.id)
      .then(async (res) => {
        if (cancelled) return;
        const allowGroup = canvas.accessMode !== 'whitelist' && res.hasGroupAccess;
        if (allowGroup && !res.myMembership) await ApiService.joinCanvas({ canvasId: canvas.id });
        if (!cancelled) setMemberOf((prev) => ({ ...prev, [canvas.id]: Boolean(res.myMembership || allowGroup) }));
      })
      .catch(() => { if (!cancelled) setMemberOf((prev) => ({ ...prev, [canvas.id]: false })); });
    return () => { cancelled = true; };
  }, [currentCanvas?.id, currentCanvas?.hasPassword, currentCanvas?.accessMode, isGuest, canBypassPassword, user?.id]);

  const groupUnlocked = Boolean(currentCanvas?.group && ApiService.getRoomPassword(currentCanvas.id));
  const whitelistGate = Boolean(currentCanvas && currentCanvas.accessMode === 'whitelist') && !canBypassPassword
    && (isGuest || memberOf[currentCanvas!.id] !== true);
  const passwordGate = Boolean(currentCanvas?.hasPassword) && !canBypassPassword && !groupUnlocked
    && !unlockedRooms.has(currentCanvas!.id) && memberOf[currentCanvas!.id] !== true;
  const serverRefused = Boolean(currentCanvas && roomAccessError?.canvasId === currentCanvas.id);
  const isWhitelistLocked = Boolean(
    currentCanvas && (currentCanvas.accessMode === 'whitelist' || (serverRefused && roomAccessError?.code === 'WHITELIST_REQUIRED'))
  );
  const refusal = serverRefused ? roomAccessError?.code : undefined;
  const knockPending = Boolean(currentCanvas && myKnockPending?.canvasId === currentCanvas.id);
  const knockRejected = Boolean(currentCanvas && myKnockRejectedCanvasId === currentCanvas.id);
  // A rejected knock also carries APPROVAL_REQUIRED in SocketContext.
  const gateMode = refusal === 'ROOM_BANNED' ? 'room_banned'
    : refusal === 'ROOM_FULL' ? 'room_full'
    : knockPending || (refusal === 'APPROVAL_REQUIRED' && !knockRejected) ? 'approval_pending'
    : knockRejected ? 'approval_rejected'
    : isWhitelistLocked ? 'whitelist' : 'password';
  const roomLocked = Boolean(currentCanvas) && (whitelistGate || passwordGate || serverRefused || knockPending || knockRejected);
  const canCreateAdjustmentLayer = Boolean(currentCanvas && !roomLocked && !authLoading && user && !isGuest
    && !isCanvasViewerForUser({ user, isGuest, members, canvasOwnerId: currentCanvas.ownerId }));
  // Remember the canvas that actually opened, for the gateway's "continue" card and room preselection.
  // Only once it has stayed open a moment: entering a room can pass through the list's first room.
  useEffect(() => {
    if (showGateway || roomLocked || !currentCanvas) return;
    const offline = OfflineSessionStore.isOfflineMode();
    const visit = {
      mode: offline ? 'offline' as const : 'online' as const,
      server: offline ? undefined : ApiService.getServerOrigin(),
      canvasId: currentCanvas.id,
      title: currentCanvas.title,
      width: currentCanvas.width,
      height: currentCanvas.height,
    };
    const timer = window.setTimeout(() => recordRecentVisit(visit), 1500);
    return () => window.clearTimeout(timer);
  }, [showGateway, roomLocked, currentCanvas?.id, currentCanvas?.title, currentCanvas?.width, currentCanvas?.height]);
  const checkingMembership = !serverRefused && !knockPending && !knockRejected && (passwordGate || whitelistGate) && !isGuest && memberOf[currentCanvas!.id] === undefined;
  // "Choose another canvas" hides the prompt so the canvas bar below can be used
  const [promptHiddenFor, setPromptHiddenFor] = useState<string | null>(null);

  const handleUnlockRoom = async (password: string) => {
    if (!currentCanvas) return;
    const id = currentCanvas.id;
    if (!isGuest) {
      // Members are remembered by the server, so the password is asked only once per account
      await ApiService.joinCanvas({ canvasId: id, roomPassword: password });
      setMemberOf((prev) => ({ ...prev, [id]: true }));
    } else if (currentCanvas.group) {
      await ApiService.verifyCanvasPassword(id, password);
    }
    setUnlockedRooms((prev) => new Set(prev).add(id));
    unlockRoom(id, password);
  };

  const lastLayerUserIdRef = useRef<string | undefined>(user?.id);

  // Load layers when activeCanvasId changes or user logs in
  // autoAssign (opening a canvas): an account with no layer of its own here gets one and starts on it
  const fetchLayers = async (
    canvasId: string,
    preferredActiveId?: string | null,
    isCancelled = () => false,
    autoAssign = false,
    preferUserLayer = false
  ) => {
    if (canvasIdRef.current !== canvasId) return;
    const request = ++layerRequestRef.current;
    const isCurrent = () => !isCancelled() && canvasIdRef.current === canvasId && layerRequestRef.current === request;
    try {
      const { layers: res, lastDrawnLayerId: serverLastLayerId } = await ApiService.listLayersWithHint(canvasId);
      if (!isCurrent()) return;
      setLayers(res);

      const isOfflineCanvas = OfflineSessionStore.isOfflineCanvas(canvasId);
      const isCanvasViewer = isCanvasViewerForUser({
        user,
        isGuest,
        members,
        canvasOwnerId: canvases.find((c) => c.id === canvasId)?.ownerId ?? null,
      });
      const drawCtx = { user, isGuest, isCanvasViewer };

      const localLastLayerId = !isGuest && user?.id ? ApiService.getLastDrawnLayerId(canvasId, user.id) : null;
      const hintLayerId = [localLastLayerId, serverLastLayerId].find((id) => {
        if (!id) return false;
        const candidate = res.find((l) => l.id === id);
        return Boolean(candidate && isLayerDrawableForUser(candidate, drawCtx, res));
      }) ?? null;

      const tryKey = `${canvasId}:${user?.id}`;
      const skipAutoAssign = shouldSkipAutoAssign({
        autoAssign,
        isOfflineCanvas,
        authLoading,
        layers: res,
        hintLayerId,
        alreadyTried: autoLayerTriedRef.current.has(tryKey),
        ctx: drawCtx,
      });
      if (!skipAutoAssign && user) {
        autoLayerTriedRef.current.add(tryKey);
        try {
          const ownerLabel = isOfflineCanvas
            ? (user.displayName || user.username || '本機畫師')
            : sanitizeOnlineGuestName(user.displayName || user.username, user.username || '畫師');
          const mine = await ApiService.createLayer(canvasId, {
            name: `${ownerLabel} 的圖層`,
            blendMode: 'normal',
            layerType: 'raster',
            isPublic: false,
          });
          if (!isCurrent()) return;
          setLayers((prev) => (prev.some((l) => l.id === mine.id) ? prev : [...prev, mine]));
          setActiveLayerId(mine.id);
          return;
        } catch {
          // No right to add layers here: pick one of the existing layers as before
        }
      }

      if (res.length > 0) {
        // Priority 1: User explicitly requested an active layer (e.g. newly created layer)
        if (preferredActiveId && res.some((l: LayerModel) => l.id === preferredActiveId)) {
          setActiveLayerId(preferredActiveId);
          return;
        }

        // Priority 2: Keep current active layer unless the signed-in account just changed (e.g. guest -> login)
        if (!preferUserLayer && res.some((l) => l.id === activeLayerIdRef.current)) {
          return;
        }

        // Priority 3: Jump to the best drawable/claimable layer for this user
        const targetLayer = pickBestInitialLayer(res, drawCtx, hintLayerId);
        setActiveLayerId(targetLayer?.id ?? null);
      } else if (!isGuest && !isCanvasViewer && !(!isOfflineCanvas && isLocalArtistUser(user))) {
        // If canvas has zero layers, automatically create an initial collaborative layer
        try {
          const initialLayer = await ApiService.createLayer(canvasId, {
            name: currentTranslations().layers.defaultRasterName.replace('{n}', '1'),
            blendMode: 'normal',
            layerType: 'raster',
            isPublic: true,
          });
          if (!isCurrent()) return;
          setLayers([initialLayer]);
          setActiveLayerId(initialLayer.id);
        } catch {
          if (isCurrent()) setActiveLayerId(null);
        }
      }
    } catch (err) {
      console.error('Failed to load layers:', err);
    } finally {
      if (isCurrent()) setSettledLayerListId(canvasId);
    }
  };

  useEffect(() => {
    let cancelled = false;
    // A locked room's layers are refused until it is unlocked; do not fetch/autoAssign while the gateway is open
    if (activeCanvasId && !roomLocked && !showGateway) {
      const isOfflineCanvas = OfflineSessionStore.isOfflineCanvas(activeCanvasId);
      if (!isOfflineCanvas && (authLoading || isLocalArtistUser(user))) {
        return () => { cancelled = true; };
      }
      const userChanged = lastLayerUserIdRef.current !== user?.id;
      lastLayerUserIdRef.current = user?.id;
      fetchLayers(activeCanvasId, null, () => cancelled, true, userChanged);
    }
    return () => { cancelled = true; };
  }, [activeCanvasId, user?.id, roomLocked, authLoading, showGateway]);

  // Another painter (or this user's other tab) resized a canvas: the workspace rebuilds at the new size
  useEffect(() => {
    const ev = canvasResizedEvent;
    if (ev) setCanvases((prev) => prev.map((c) => (c.id === ev.canvasId ? { ...c, width: ev.width, height: ev.height, ...(ev.canvasMode ? { canvasMode: ev.canvasMode, exportFrame: null } : {}) } : c)));
  }, [canvasResizedEvent]);

  useEffect(() => {
    if (!canvasCreatedEvent?.canvas || OfflineSessionStore.isOfflineMode()) return;
    const created = canvasCreatedEvent.canvas;
    const closed = loadClosedOnlineCanvasIds(ApiService.getServerOrigin());
    if (closed.has(created.id)) return;
    setCanvases((prev) => (prev.some((c) => c.id === created.id) ? prev : [...prev, created]));
  }, [canvasCreatedEvent]);

  useEffect(() => {
    if (!canvasUpdatedEvent) return;
    const { canvasId, title, bgColor, accessMode, hasPassword, updatedAt } = canvasUpdatedEvent;
    setCanvases((prev) => prev.map((canvas) => {
      if (canvas.id !== canvasId || canvas.updatedAt > updatedAt) return canvas;
      const validMode = accessMode === 'invite' || accessMode === 'password' || accessMode === 'whitelist';
      return {
        ...canvas,
        title,
        bgColor,
        accessMode: validMode ? accessMode : canvas.accessMode,
        hasPassword: typeof hasPassword === 'boolean'
          ? hasPassword
          : (validMode && !canvas.group ? accessMode === 'password' : canvas.hasPassword),
        updatedAt,
      };
    }));
    // Re-evaluate membership / unlock cache when access mode changes
    setMemberOf((prev) => {
      if (!(canvasId in prev)) return prev;
      const next = { ...prev };
      delete next[canvasId];
      return next;
    });
    if (accessMode === 'invite') {
      if (activeCanvasId === canvasId) joinCanvas(canvasId);
    } else {
      setUnlockedRooms((prev) => {
        if (!prev.has(canvasId)) return prev;
        const next = new Set(prev);
        next.delete(canvasId);
        return next;
      });
    }
  }, [canvasUpdatedEvent]);

  useEffect(() => {
    if (!canvasDeletedEvent?.canvasId || OfflineSessionStore.isOfflineMode()) return;
    const deletedId = canvasDeletedEvent.canvasId;
    const remaining = canvasesRef.current.filter((c) => c.id !== deletedId);
    if (remaining.length === canvasesRef.current.length) return;
    setCanvases(remaining);
    if (activeCanvasId === deletedId) {
      const nextId = resolveNextCanvasAfterClose(canvasesRef.current, deletedId);
      if (nextId) {
        joinCanvas(nextId);
      } else {
        clearActiveCanvas();
        returningToGateway.current = true;
        setShowGateway(true);
      }
    }
  }, [canvasDeletedEvent]);

  // Real-time synchronization of Layer updates from Socket
  useEffect(() => {
    if (layersSyncEvent && layersSyncEvent.layers && layersSyncEvent.canvasId === activeCanvasId) {
      setLayers(layersSyncEvent.layers);
    }
  }, [layersSyncEvent]);

  // Phase 2.5: Register Serverless WebRTC P2P Star Canvas Bridge
  useEffect(() => {
    p2pStarSession.registerBridge({
      getCurrentCanvas: () => canvasesRef.current.find((c) => c.id === canvasIdRef.current) || null,
      getCurrentLayers: () => layersRef.current,
      exportLayerVectors: async (layerId, targetCanvasId) => {
        const cid = targetCanvasId ?? canvasIdRef.current;
        if (cid && OfflineSessionStore.isOfflineCanvas(cid)) {
          const { bundle } = await OfflineSessionStore.getSnapshot(cid);
          return bundle.layers.find(l => l.layerId === layerId)?.vectorStrokes ?? [];
        }
        const access = projectAccessRef.current;
        return access?.ready && access.canvasId === cid ? access.readVectorStrokes?.(layerId) ?? [] : [];
      },
      exportLayerTiles: async (layerId: string, targetCanvasId?: string) => {
        const cid = targetCanvasId ?? canvasIdRef.current;
        // The stored copy has every ordered edit; the screen may still be behind on the last ones
        if (cid && OfflineSessionStore.isOfflineCanvas(cid)) {
          const snap = await OfflineSessionStore.getSnapshot(cid);
          return snap.bundle.layers.find((l) => l.layerId === layerId)?.tiles ?? [];
        }
        const access = projectAccessRef.current;
        if (access?.ready && access.canvasId === cid && access.readLayerTiles) {
          return access.readLayerTiles(layerId);
        }
        return [];
      },
      exportStoredCanvas: async (canvasId) => {
        if (!OfflineSessionStore.isOfflineCanvas(canvasId)) return null;
        const { bundle } = await OfflineSessionStore.getSnapshot(canvasId);
        const { canvas } = await OfflineSessionStore.getCanvas(canvasId);
        const { layers: stored } = await ApiService.listLayersWithHint(canvasId);
        return { canvas, layers: stored,
          tilesByLayer: new Map(bundle.layers.map(l => [l.layerId, l.tiles])),
          vectorsByLayer: new Map(bundle.layers.map(l => [l.layerId, l.vectorStrokes ?? []])),
        };
      },
      prepareGuestCanvas: async (hostCanvas, hostLayers, replacesCanvasId) => {
        OfflineSessionStore.setSessionMode('offline');
        const created = await OfflineSessionStore.createP2PGuestCanvas(hostCanvas, hostLayers);
        uncloseOfflineCanvas(created.canvas.id);
        const nextCanvases = [...canvasesRef.current.filter((c) => c.id !== created.canvas.id && c.id !== replacesCanvasId), created.canvas];
        canvasesRef.current = nextCanvases;
        canvasIdRef.current = created.canvas.id;
        layersRef.current = created.layers;
        setCanvases(nextCanvases);
        setLayers(created.layers);
        const firstVisible = created.layers.find((l) => l.layerType !== 'mask') ?? created.layers[0];
        const keepsLayer = replacesCanvasId && created.layers.some((l) => l.id === activeLayerIdRef.current);
        if (firstVisible && !keepsLayer) setActiveLayerId(firstVisible.id);
        setReturnToLobby(false);
        setShowGateway(false);
        joinCanvas(created.canvas.id);
        // The copy at the old size; the workspace may still be putting its last stroke away
        if (replacesCanvasId) setTimeout(() => { ApiService.deleteCanvas(replacesCanvasId).catch((err) => console.warn('[P2P] Old copy not removed:', err)); }, 5000);
        return created.canvas.id;
      },
      applyRemoteLayersSync: (localCid, remoteLayers, meta) => {
        const synced = OfflineSessionStore.isOfflineCanvas(localCid)
          ? OfflineSessionStore.replaceP2PLayers(localCid, remoteLayers)
          : remoteLayers;
        if (canvasIdRef.current === localCid) {
          setLayers(synced);
          emitP2PLayersSync(localCid, synced);
          if (meta.action === 'delete') {
            const active = synced.find((l) => l.id === activeLayerIdRef.current);
            if (!active) {
              const fallback = synced.find((l) => l.layerType !== 'mask') ?? synced[0];
              if (fallback) setActiveLayerId(fallback.id);
            }
          }
        }
      },
      applyRemoteTilePatch: (packet, localCid) => {
        const vectors = vectorPatch(packet.layerId, packet);
        let storedSeq: number | undefined;
        if (OfflineSessionStore.isOfflineCanvas(localCid)) {
          storedSeq = vectors.vectorAdded || vectors.vectorRemovedIds
            ? OfflineSessionStore.commitLocalOp(localCid, packet.layerId, 'TILE_PATCH', {
                ...vectors, tiles: packet.tiles, isUndo: packet.isUndo, actionDesc: packet.actionDesc,
              })
            : OfflineSessionStore.commitLocalTilePatch(
                localCid, packet.layerId, packet.tiles, packet.actionDesc, packet.isUndo, packet.layerType
              );
        }
        if (canvasIdRef.current === localCid) {
          enqueueP2PRemoteOp({
            type: 'OP_BROADCAST',
            canvasId: localCid,
            seq: packet.seq,
            storedSeq,
            userId: packet.senderUserId,
            displayName: packet.senderName,
            layerId: packet.layerId,
            opType: 'TILE_PATCH',
            payload: {
              tiles: packet.tiles,
              ...vectors,
              clientOpId: packet.clientOpId,
              baseSeq: packet.baseSeq,
              ...(p2pStarSession.getTileOrder() ? { roomOrdered: true } : {}),
              ...(packet.layerType ? { layerType: packet.layerType } : {}),
              ...(packet.samplePoints?.length && packet.size
                ? { samplePoints: packet.samplePoints, size: packet.size }
                : {}),
            },
            timestamp: packet.timestamp,
          });
        }
      },
      applyInitialSyncTiles: (localCid, layerId, tiles, vectorAdded) => {
        if (OfflineSessionStore.isOfflineCanvas(localCid)) {
          if (vectorAdded?.length) OfflineSessionStore.commitLocalOp(localCid, layerId, 'TILE_PATCH', { tiles, vectorAdded });
          else OfflineSessionStore.commitLocalTilePatch(localCid, layerId, tiles, 'P2P Initial Sync', false);
        }
        if (canvasIdRef.current === localCid) {
          enqueueP2PRemoteOp({
            type: 'OP_BROADCAST',
            canvasId: localCid,
            seq: 0,
            userId: 'p2p-host',
            displayName: 'P2P Host',
            layerId,
            opType: 'TILE_PATCH',
            payload: { tiles, vectorAdded },
            timestamp: Date.now(),
          });
        }
      },
      confirmTilePatch: (localCid, layerId, clientOpId, seq, tiles = []) => {
        const storedSeq = tiles.length && OfflineSessionStore.isOfflineCanvas(localCid)
          ? OfflineSessionStore.commitLocalTilePatch(localCid, layerId, tiles)
          : undefined;
        if (canvasIdRef.current === localCid) {
          enqueueP2PRemoteOp(ownTilePatchConfirmation(localCid, layerId, clientOpId, seq, tiles, { storedSeq }));
        }
      },
      onPaperColor: (localCid, color) => { void handleUpdateCanvasBgColorRef.current(localCid, color); },
      onRemoteCursor: (packet) => {
        const cid = canvasIdRef.current;
        if (!cid) return;
        emitP2PRemoteCursor({
          type: 'CURSOR',
          canvasId: cid,
          userId: packet.senderUserId,
          displayName: packet.displayName,
          color: '#22D3EE',
          x: packet.x,
          y: packet.y,
          pressure: 0.5,
          isDrawing: packet.isDrawing,
          brushSize: packet.brushSize,
          ...(typeof packet.shotId === 'string' ? { shotId: packet.shotId } : {}),
        });
      },
      onRemotePreviewDab: (packet) => {
        const cid = canvasIdRef.current;
        if (!cid) return;
        emitP2PRemotePreviewDab({
          type: 'PREVIEW_DAB',
          canvasId: cid,
          userId: packet.senderUserId,
          layerId: packet.layerId,
          dabs: packet.dabs,
          color: packet.color,
          brushSize: packet.brushSize,
          opacity: packet.opacity ?? 1,
          isEraser: Boolean(packet.isEraser),
          quickShapePreviewId: packet.quickShapePreviewId,
        });
      },
      flushLocalBackup: async () => {
        await OfflineSessionStore.flushPendingWrites();
      },
    });
    return () => {
      p2pStarSession.registerBridge(null);
    };
  }, [p2pStarSession]);

  useEffect(() => {
    if (layerUpdateEvent?.layer && layerUpdateEvent.layer.canvasId === activeCanvasId) {
      setLayers((prev) => {
        const exists = prev.some((l) => l.id === layerUpdateEvent.layer.id);
        if (exists) {
          return prev.map((l) =>
            l.id === layerUpdateEvent.layer.id ? layerUpdateEvent.layer : l
          );
        } else {
          return [...prev, layerUpdateEvent.layer];
        }
      });
    }
  }, [layerUpdateEvent]);

  const activeLayer = layers.find((l) => l.id === activeLayerId) || null;

  // Canvas Actions
  const handleCreateCanvas = async (dto: CreateCanvasDto) => {
    if (isGuest) {
      setIsAuthModalOpen(true);
      return;
    }
    const res = await ApiService.createCanvas(dto);
    uncloseOfflineCanvas(res.canvas.id);
    uncloseOnlineCanvas(res.canvas.id);
    setCanvases((prev) => (prev.some((c) => c.id === res.canvas.id) ? prev : [...prev, res.canvas]));
    joinCanvas(res.canvas.id);
  };

  const handleRenameCanvas = async (canvasId: string, newTitle: string) => {
    try {
      const updated = await ApiService.updateCanvas(canvasId, { title: newTitle });
      setCanvases((prev) => prev.map((c) => (c.id === canvasId ? updated : c)));
    } catch (err: any) {
      void atelierAlert(err.message || '無法重命名畫布', { tone: 'danger' });
    }
  };

  const handleUpdateCanvasBgColor = async (canvasId: string, bgColor: string) => {
    try {
      const { title, bgColor: savedColor, accessMode, updatedAt } = await ApiService.updateCanvas(canvasId, { bgColor });
      setCanvases((prev) => prev.map((canvas) => canvas.id === canvasId && canvas.updatedAt <= updatedAt
        ? { ...canvas, title, bgColor: savedColor, accessMode, updatedAt }
        : canvas));
      markCanvasDirty(canvasId);
      p2pStarSession.setPaperColor(canvasId, savedColor);
    } catch (error) {
      console.warn('[canvas] Could not update paper color:', error);
    }
  };
  handleUpdateCanvasBgColorRef.current = handleUpdateCanvasBgColor;

  const handleDeleteCanvas = async (canvasId: string) => {
    try {
      const nextId = activeCanvasId === canvasId ? resolveNextCanvasAfterClose(canvases, canvasId) : null;
      await ApiService.deleteCanvas(canvasId);
      openedProjectPathByCanvasIdRef.current.delete(canvasId);
      void canvasPinRefStore.deleteCanvas(canvasId);
      backupReminder.forget(canvasId);
      savedSelections.deleteCanvas(canvasId).catch((error) => console.warn('[Selections] Not deleted with the canvas:', error));
      canvasSnapshotStore.deleteCanvas(canvasId).catch((error) => console.warn('[Snapshots] Not deleted with the canvas:', error));
      removeCanvasFromStack(canvasId);
      uncloseOfflineCanvas(canvasId);
      const remaining = canvases.filter((c) => c.id !== canvasId);
      setCanvases(remaining);
      if (activeCanvasId === canvasId) {
        if (nextId) {
          joinCanvas(nextId);
        } else if (remaining.length > 0) {
          joinCanvas(remaining[0].id);
        } else {
          clearActiveCanvas();
          returningToGateway.current = true;
          setShowGateway(true);
        }
      }
    } catch (err: any) {
      void atelierAlert(err.message || '無法刪除畫布', { tone: 'danger' });
    }
  };

  const handleCloseOfflineCanvas = async (canvas: CanvasModel) => {
    const canvasId = canvas.id;
    const closing = closingOfflineTabsRef.current;
    if (!OfflineSessionStore.isOfflineMode() || !OfflineSessionStore.isOfflineCanvas(canvasId) || closing.has(canvasId)) return;
    closing.add(canvasId);
    try {
      const access = projectAccessRef.current;
      if (access?.ready && access.canvasId === canvasId) await access.flushEdits();
      await OfflineSessionStore.flushPendingWrites();

      if (await cloudSyncEngine.shouldPromptSyncOnClose(canvas.id)) {
        const choice = await atelierChoose(t.settings.cloudSyncClosePrompt, {
          title: t.settings.tabCloudSync,
          confirmLabel: t.settings.cloudSyncCloseNow,
          otherLabel: t.settings.cloudSyncCloseSkip,
        });
        if (choice === null) return;
        if (choice === 'confirm') {
          const result = await cloudSyncEngine.pushCanvas(canvas.id);
          if (result.conflictCopyFileName) {
            await atelierAlert(`${t.settings.cloudSyncCloseConflict}\n${result.conflictCopyFileName}`, { title: t.settings.tabCloudSync });
          }
        }
      }

      const openCanvases = canvasesRef.current;
      if (!OfflineSessionStore.isOfflineMode() || !openCanvases.some((item) => item.id === canvasId)) return;
      const wasActive = getActiveCanvasId() === canvasId;
      const nextId = wasActive ? resolveNextCanvasAfterClose(openCanvases, canvasId) : null;
      closedOfflineTabsRef.current.add(canvasId);
      openedProjectPathByCanvasIdRef.current.delete(canvasId);
      saveClosedOfflineCanvasIds(closedOfflineTabsRef.current);
      const remaining = openCanvases.filter((item) => item.id !== canvasId);
      canvasesRef.current = remaining;
      setCanvases(remaining);
      if (wasActive) {
        if (nextId) {
          joinCanvas(nextId);
        } else {
          clearActiveCanvas();
          returningToGateway.current = true;
          setShowGateway(true);
        }
      }
    } catch (error) {
      const message = error instanceof Error && error.message
        ? `${t.settings.cloudSyncCloseFailed}\n${error.message}`
        : t.settings.cloudSyncCloseFailed;
      await atelierAlert(message, { title: t.settings.tabCloudSync, tone: 'danger' });
    } finally {
      closing.delete(canvasId);
    }
  };

  const handleCloseOnlineCanvas = (canvas: CanvasModel) => {
    if (OfflineSessionStore.isOfflineMode() || OfflineSessionStore.isOfflineCanvas(canvas.id)) return;
    const nextId = activeCanvasId === canvas.id ? resolveNextCanvasAfterClose(canvases, canvas.id) : null;
    const origin = ApiService.getServerOrigin();
    const closedOnline = loadClosedOnlineCanvasIds(origin);
    closedOnline.add(canvas.id);
    saveClosedOnlineCanvasIds(origin, closedOnline);
    const remaining = canvases.filter((c) => c.id !== canvas.id);
    setCanvases(remaining);
    if (activeCanvasId === canvas.id) {
      if (nextId) {
        joinCanvas(nextId);
      } else {
        clearActiveCanvas();
        returningToGateway.current = true;
        setShowGateway(true);
      }
    }
  };

  // Layer Actions: creates right above currently active layer
  const handleCreateLayer = async (
    name: string,
    blendMode: BlendMode = 'normal',
    layerType: LayerType = 'raster',
    aboveLayerId?: string | null,
    parentId?: string | null,
    // meta: animation folder / text source; select: false keeps the active layer (masks, frames made in passing)
    // asPlaced: undo and redo put a layer back exactly where it was
    // autoClip: a layer the painter adds inside a clipping chain joins it (向下剪裁), like other painting apps
    extra?: { meta?: LayerMeta | null; select?: boolean; belowLayerId?: string; autoClip?: boolean; asPlaced?: boolean }
  ): Promise<LayerModel | null> => {
    if (!activeCanvasId) return null;
    try {
      const selected = layers.find((layer) => layer.id === (aboveLayerId ?? activeLayerId));
      let targetAbove = aboveLayerId !== undefined ? aboveLayerId : (activeLayerId || undefined);
      let targetParent = parentId !== undefined ? parentId
        : selected?.layerType === 'group' ? selected.id : selected?.parentId;
      if (parentId === undefined) {
        // Place quick-created layers outside folders this painter has no permission to use.
        let leftGroup: LayerModel | null = null;
        for (let g = layers.find((l) => l.id === targetParent); g && !folderAccess.canAdd(g); g = layers.find((l) => l.id === g!.parentId)) leftGroup = g;
        if (leftGroup) {
          targetParent = leftGroup.parentId;
          const inside = (l: LayerModel): boolean => { for (let p = l.parentId; p; p = layers.find((x) => x.id === p)?.parentId ?? null) if (p === leftGroup!.id) return true; return false; };
          targetAbove = [leftGroup, ...layers.filter(inside)].sort((a, b) => b.sortOrder - a.sortOrder)[0].id; // above everything it held
        }
      }
      // 多鏡頭: a layer made outside every shot (no layer picked, or one in another shot) lands at the top
      // of this viewer's current shot; layers made next to a shared layer stay shared, and new shots stay on top
      if (!targetParent && layerType !== 'mask' && !extra?.meta?.shot && !extra?.meta?.page && !extra?.belowLayerId && !extra?.asPlaced && soloFoldersOf(layers).length) {
        const current = resolveCurrentShot(layers, loadCurrentShot(activeCanvasId));
        const anchor = targetAbove ? layers.find((l) => l.id === targetAbove) : null;
        const anchorShot = anchor ? shotOfLayer(layers, anchor.id) : null;
        if (current && (!anchor || (anchorShot && anchorShot !== current))) {
          targetParent = current;
          targetAbove = undefined;
          extra = { ...extra, belowLayerId: current };
        }
      }
      const autoClip = Boolean(extra?.autoClip) && layerType !== 'group' && layerType !== 'mask' &&
        shouldAutoClipInsertedLayer(layers, {
          parentId: targetParent || null,
          ...(extra?.belowLayerId ? { belowId: extra.belowLayerId } : { aboveId: targetAbove ?? null }),
        });
      if (p2pStarSession.isActive()) {
        let created = await p2pStarSession.requestCreateLayer({
          name,
          blendMode,
          layerType,
          ...(extra?.belowLayerId ? { belowLayerId: extra.belowLayerId } : { aboveLayerId: targetAbove }),
          parentId: targetParent || null,
          ...(extra?.meta !== undefined ? { meta: extra.meta } : {}),
        });
        if (created && autoClip) {
          await p2pStarSession.requestUpdateLayer({ layerId: created.id, patch: { clipToBelow: true } });
          created = { ...created, clipToBelow: true };
        }
        if (created && extra?.select !== false) setActiveLayerId(created.id);
        markCanvasDirty(activeCanvasId);
        return created;
      }
      let newLayer = await ApiService.createLayer(activeCanvasId, {
        name,
        blendMode,
        layerType,
        isPublic: false,
        ...(extra?.belowLayerId ? { belowLayerId: extra.belowLayerId } : { aboveLayerId: targetAbove }),
        parentId: targetParent || undefined,
        ...(extra?.meta !== undefined ? { meta: extra.meta } : {}),
      });
      if (canvasIdRef.current !== activeCanvasId) return null;
      if (autoClip) {
        newLayer = await ApiService.updateLayer(activeCanvasId, newLayer.id, { clipToBelow: true });
        if (canvasIdRef.current !== activeCanvasId) return null;
      }

      // Optimistically insert immediately above targetAbove in local layers state
      setLayers((prev) => {
        if (prev.some((layer) => layer.id === newLayer.id)) return prev;
        if (!targetAbove) return [...prev, newLayer];
        const idx = prev.findIndex((l) => l.id === targetAbove);
        if (idx === -1) return [...prev, newLayer];
        const copy = [...prev];
        copy.splice(idx + 1, 0, newLayer);
        return copy;
      });
      if (extra?.select !== false) setActiveLayerId(newLayer.id);
      await fetchLayers(activeCanvasId, extra?.select !== false ? newLayer.id : undefined);
      markCanvasDirty(activeCanvasId);
      return newLayer;
    } catch (err: any) {
      void atelierAlert(err.message || '建立圖層失敗', { tone: 'danger' });
      return null;
    }
  };

  const handleTogglePluginPanel = useCallback((pluginId: string, panelId: string) => {
    const plugin = getPlugins().find(({ manifest, enabled }) => enabled && manifest.id === pluginId)?.manifest;
    if (!plugin || !isModernPluginManifest(plugin) || !plugin.permissions.includes('ui:panel')) return;
    if (!plugin.panels.some((p) => p.id === panelId)) return;
    const key = `${pluginId}:${panelId}`;
    setOpenPluginPanels((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  }, []);

  const handleRunPlugin = async (pluginId: string, commandId: string) => {
    const strings = getPluginLabels(language);
    if (runningPlugin.current) return showProjectToast(strings.working);
    const plugin = getPlugins().find(({ manifest, enabled }) => enabled && manifest.id === pluginId)?.manifest;
    if (!plugin?.commands.some(command => command.id === commandId)) return;
    const canvasId = currentCanvas?.id;
    if (!currentCanvas || roomLocked || pluginAccessRef.current?.canvasId !== canvasId) return showProjectToast(strings.needed);
    runningPlugin.current = true;
    const displayName = resolvePluginName(plugin, language);
    const controller = new AbortController();
    pluginCmdAbortRef.current = controller;
    try {
      if (isModernPluginManifest(plugin)) {
        const access = pluginAccessRef.current;
        if (!access || access.canvasId !== canvasId) return;
        const result = await access.runV2Command(plugin, commandId, {
          signal: controller.signal,
          onSlowStart: () => setSlowPluginCommand(displayName),
        });
        if (!getPlugins().some(entry => entry.enabled && entry.manifest === plugin)) return;
        if (canvasIdRef.current !== canvasId) return;
        showProjectToast(result.notice || `${displayName} · ${strings.done}`);
        return;
      }
      const { runPlugin } = await import('./plugins/runPlugin');
      const action = await runPlugin(plugin, commandId, {
        width: currentCanvas.width, height: currentCanvas.height, dpi: clampDpi(currentCanvas.dpi ?? 300),
      });
      if (!getPlugins().some(entry => entry.enabled && entry.manifest === plugin)) return;
      const access = pluginAccessRef.current;
      if (canvasIdRef.current !== canvasId || !access || access.canvasId !== canvasId) return;
      if (action.kind === 'message') return showProjectToast(action.text);
      if (!await access.apply(action)) return showProjectToast(strings.failed);
      showProjectToast(`${displayName} · ${strings.done}`);
    } catch (error) {
      if (controller.signal.aborted) {
        showProjectToast(strings.aborted);
      } else {
        showProjectToast(`${strings.failed} ${error instanceof Error ? error.message : ''}`);
      }
    } finally {
      if (pluginCmdAbortRef.current === controller) pluginCmdAbortRef.current = null;
      setSlowPluginCommand(null);
      runningPlugin.current = false;
    }
  };

  const handleRunPluginRef = useRef(handleRunPlugin);
  handleRunPluginRef.current = handleRunPlugin;

  const handleSelectPluginTool = useCallback((pluginId: string, toolId: string) => {
    pluginAccessRef.current?.selectPluginTool(pluginId, toolId);
  }, []);

  useEffect(() => {
    const onPluginShortcut = (e: Event) => {
      const detail = (e as CustomEvent<ParsedPluginShortcutId>).detail;
      if (!detail) return;
      if (detail.kind === 'command') {
        void handleRunPluginRef.current(detail.pluginId, detail.commandId);
      } else if (detail.kind === 'panel') {
        handleTogglePluginPanel(detail.pluginId, detail.panelId);
      } else if (detail.kind === 'tool') {
        handleSelectPluginTool(detail.pluginId, detail.toolId);
      }
    };
    window.addEventListener('atelier:plugin-shortcut', onPluginShortcut);
    return () => window.removeEventListener('atelier:plugin-shortcut', onPluginShortcut);
  }, [handleTogglePluginPanel, handleSelectPluginTool]);

  const handlePluginPanelAction = useCallback(
    async (
      plugin: PluginManifestModern,
      panelId: string,
      actionId: string,
      values: PluginPanelValues,
      options: { onSlowStart?: () => void; signal?: AbortSignal },
    ) => {
      const strings = getPluginLabels(language);
      const canvasId = currentCanvas?.id;
      const access = pluginAccessRef.current;
      if (!currentCanvas || roomLocked || !access || access.canvasId !== canvasId) {
        throw new Error(strings.needed);
      }
      return access.runV2PanelAction(plugin, panelId, actionId, values, options);
    },
    [currentCanvas, roomLocked, language],
  );

  const handleToggleLock = async (layer: LayerModel) => {
    if (!activeCanvasId) return;
    if (p2pStarSession.isActive()) return handleUpdateLayerProps(layer.id, { isLocked: !layer.isLocked });
    const isOwner = user?.id === layer.ownerId;
    const isAdmin = user?.serverRole === 'admin';
    if (!isOwner && !isAdmin) {
      void atelierAlert('無權限：您不是該圖層擁有者，無法修改鎖定狀態', { tone: 'danger' });
      return;
    }
    try {
      const updated = await ApiService.updateLayer(activeCanvasId, layer.id, {
        isLocked: !layer.isLocked,
      });
      setLayers((prev) => replaceLayer(prev, updated));
    } catch (err: any) {
      void atelierAlert(err.message || '無權限修改該圖層鎖定狀態', { tone: 'danger' });
    }
  };

  const handleToggleVisibility = async (layer: LayerModel) => {
    if (!activeCanvasId) return;
    if (p2pStarSession.isActive()) return handleUpdateLayerProps(layer.id, { isVisible: !layer.isVisible });
    const isOwner = user?.id === layer.ownerId;
    const isAdmin = user?.serverRole === 'admin';
    if (!isOwner && !isAdmin && !layer.isPublic) {
      void atelierAlert('無權限：您不是該圖層擁有者，無法修改他人圖層可見度', { tone: 'danger' });
      return;
    }
    try {
      const updated = await ApiService.updateLayer(activeCanvasId, layer.id, {
        isVisible: !layer.isVisible,
      });
      setLayers((prev) => replaceLayer(prev, updated));
    } catch (err: any) {
      void atelierAlert(err.message || '無權限修改該圖層可見度', { tone: 'danger' });
    }
  };

  /** Deletes a layer; a group goes with everything inside it (other painters' layers in it move up out of it) */
  const handleDeleteLayer = async (layerId: string, opts?: { keepContents?: boolean }): Promise<{ deleted: string[]; lifted: string[] } | false> => {
    if (!activeCanvasId) return false;
    const liveLayers = layersRef.current;
    const target = liveLayers.find((l) => l.id === layerId);
    if (p2pStarSession.isActive()) {
      const p2pRes = await p2pStarSession.requestDeleteLayer(layerId, opts);
      if (p2pRes) markCanvasDirty(activeCanvasId);
      return p2pRes;
    }
    const isOwner = target && user?.id === target.ownerId;
    const isAdmin = user?.serverRole === 'admin';
    if (!isOwner && !isAdmin) {
      void atelierAlert('無權限：您不是該圖層擁有者，無法刪除他人圖層', { tone: 'danger' });
      return false;
    }
    try {
      // keepContents (undo of a new group): its layers stay, moved up out of it
      const res = await ApiService.deleteLayer(activeCanvasId, layerId, !opts?.keepContents);
      if (canvasIdRef.current !== activeCanvasId) return false;
      const deleted = res?.deletedIds?.length ? res.deletedIds : [layerId];
      const lifted = res?.liftedIds ?? [];
      const gone = new Set(deleted);
      const isGone = (l: LayerModel) => gone.has(l.id) || (l.layerType === 'mask' && Boolean(l.parentId) && gone.has(l.parentId!));
      setLayers((prev) => prev.filter((l) => !isGone(l)).map((l) => (lifted.includes(l.id) ? { ...l, parentId: target?.parentId ?? null } : l)));
      const latestLayers = layersRef.current;
      const active = latestLayers.find((l) => l.id === activeLayerIdRef.current);
      if (!active || isGone(active)) {
        // The layer right below what went, else the top one
        const left = latestLayers.filter((l) => !isGone(l) && l.layerType !== 'mask').sort((a, b) => b.sortOrder - a.sortOrder);
        const next = left.find((l) => target && l.sortOrder < target.sortOrder && !lifted.includes(l.id)) ?? left[0];
        if (next) setActiveLayerId(next.id);
      }
      markCanvasDirty(activeCanvasId);
      return { deleted, lifted };
    } catch (err: any) {
      void atelierAlert(err.message || '無權限刪除該圖層', { tone: 'danger' });
      return false;
    }
  };

  const handleTransferLayer = async (layerId: string, targetUserId: string) => {
    if (!activeCanvasId) return;
    try {
      transferLayer(layerId, targetUserId);
      const updated = await ApiService.transferLayer(activeCanvasId, layerId, targetUserId);
      if (updated) {
        setLayers((prev) => prev.map((l) => (l.id === layerId ? updated : l)));
      }
      await fetchLayers(activeCanvasId);
    } catch (err: any) {
      void atelierAlert(err.message || '轉交圖層失敗', { tone: 'danger' });
    }
  };

  const handleReleaseLayer = async (layerId: string) => {
    // Optimistic local update
    setLayers((prev) =>
      prev.map((l) =>
        l.id === layerId ? { ...l, ownerId: null, isPublic: true } : l
      )
    );
    try {
      if (activeCanvasId) {
        const updated = await ApiService.releaseLayer(activeCanvasId, layerId);
        if (updated) {
          setLayers((prev) =>
            prev.map((l) => (l.id === layerId ? updated : l))
          );
        }
      }
    } catch (e) {
      console.warn('REST releaseLayer fallback error:', e);
    }
    if (canvasIdRef.current !== activeCanvasId) return;
    releaseLayer(layerId);
    if (activeCanvasId) {
      await fetchLayers(activeCanvasId);
    }
  };

  const handleClaimLayer = async (layerId: string, force: boolean = false) => {
    const myId = user?.id || 'guest';
    setLayers((prev) =>
      prev.map((l) =>
        l.id === layerId ? { ...l, ownerId: myId, isPublic: false } : l
      )
    );
    try {
      if (activeCanvasId) {
        const updated = await ApiService.claimLayer(activeCanvasId, layerId);
        if (updated) {
          setLayers((prev) =>
            prev.map((l) => (l.id === layerId ? updated : l))
          );
        }
      }
    } catch (e) {
      console.warn('REST claimLayer fallback error:', e);
    }
    if (canvasIdRef.current !== activeCanvasId) return;
    claimLayer(layerId, force);
    if (activeCanvasId) {
      await fetchLayers(activeCanvasId);
    }
  };

  const handleReorderLayer = async (layerId: string, newSortOrder: number, ascendingIds?: string[]) => {
    // 1. Optimistically update local layers state immediately
    setLayers((prev) => {
      const copy = [...prev];
      if (ascendingIds) {
        // The layer panel's list has no masks: each stays right above its layer
        const at = new Map(ascendingIds.map((id, idx) => [id, (idx + 1) * 10]));
        const next = copy.map((l) => {
          const own = at.get(l.id);
          if (own !== undefined) return { ...l, sortOrder: own };
          const owner = l.layerType === 'mask' && l.parentId ? at.get(l.parentId) : undefined;
          return owner !== undefined ? { ...l, sortOrder: owner + 5 } : l;
        });
        return tidyLayerModels(next).layers;
      }
      return tidyLayerModels(copy.map((l) => (l.id === layerId ? { ...l, sortOrder: newSortOrder } : l))).layers;
    });

    if (activeCanvasId && p2pStarSession.isActive()) {
      await p2pStarSession.requestReorderLayers(ascendingIds
        ?? layers.map((l) => (l.id === layerId ? { ...l, sortOrder: newSortOrder } : l)).sort((a, b) => a.sortOrder - b.sortOrder).map((l) => l.id));
      markCanvasDirty(activeCanvasId);
      return;
    }

    // 2. Emit over socket AND REST API for rock-solid persistence
    if (ascendingIds) {
      reorderLayersList(ascendingIds);
      if (activeCanvasId) {
        try {
          await ApiService.reorderLayers(activeCanvasId, ascendingIds);
        } catch (err) {
          console.warn('[reorderLayers REST fallback]', err);
        }
      }
    } else {
      reorderLayer(layerId, newSortOrder);
    }
    if (activeCanvasId) markCanvasDirty(activeCanvasId);
  };

  const handleUpdateLayerProps = async (layerId: string, props: Partial<LayerModel>) => {
    if (!activeCanvasId) return;
    if (p2pStarSession.isActive()) {
      await p2pStarSession.requestUpdateLayer({ layerId, patch: props });
      markCanvasDirty(activeCanvasId);
      return;
    }
    try {
      const updated = await ApiService.updateLayer(activeCanvasId, layerId, props);
      setLayers((prev) => {
        const next = props.sortOrder !== undefined
          ? prev.map((l) => (l.id === layerId ? updated : l))
          : replaceLayer(prev, updated);
        return props.parentId !== undefined || props.sortOrder !== undefined
          ? tidyLayerModels(next).layers
          : next;
      });
      markCanvasDirty(activeCanvasId);
    } catch (err: any) {
      console.error('Update layer props error:', err);
      showProjectToast(t.toolsM6.layerSaveFailed.replace('{reason}', err?.message || String(err)));
    }
  };

  const handleCanvasResized = (width: number, height: number, dpi?: number, unit?: CanvasUnit, canvasMode?: CanvasMode) => {
    if (!activeCanvasId) return;
    setCanvases((prev) =>
      prev.map((c) =>
        c.id === activeCanvasId
          ? {
              ...c,
              width,
              height,
              ...(canvasMode ? { canvasMode } : {}),
              ...(canvasMode === 'fixed' && c.canvasMode === 'infinite' ? { exportFrame: null } : {}),
              ...(dpi !== undefined ? { dpi: clampDpi(dpi) } : {}),
              ...(unit !== undefined ? { unit } : {}),
            }
          : c
      )
    );
    // Text, rulers, camera frames, … moved with the picture. In a room the server sends the list
    if (OfflineSessionStore.isOfflineCanvas(activeCanvasId)) void fetchLayers(activeCanvasId);
    if (p2pRoomActiveRef.current && p2pCanvasIdRef.current === activeCanvasId) void p2pStarSession.resendCanvas();
    markCanvasDirty(activeCanvasId);
  };

  const handleGetLayerCanvases = async (): Promise<LayerCanvasItem[]> => {
    const access = projectAccessRef.current;
    if (access?.canvasId === currentCanvas?.id && access) {
      return access.readLayers();
    }
    // Fallback if not registered
    return layers.map((layer) => {
      const c = document.createElement('canvas');
      c.width = currentCanvas?.width || 2048;
      c.height = currentCanvas?.height || 2048;
      return { layer, canvas: c };
    });
  };

  useEffect(() => {
    const handleExportPreset = (event: Event) => {
      const request = (event as CustomEvent<AutoActionParams['export.preset'] & {
        complete?: (saved: boolean) => void;
        signal?: AbortSignal;
      }>).detail;
      if (!request) return;
      event.preventDefault();
      const exportArtwork = async () => {
        if (request.signal?.aborted) return false;
        const access = projectAccessRef.current;
        if (showGateway || roomLocked || !currentCanvas || !access?.ready || access.canvasId !== currentCanvas.id) {
          showProjectToast(t.navbar.projectLoading);
          return false;
        }
        const canvas = currentCanvas;
        const { listAllExportPresets } = await import('./engine/exportPresets');
        const preset = request.presetId ? listAllExportPresets().find(({ id }) => id === request.presetId) : undefined;
        const format = request.format ?? preset?.format;
        if (!format) {
          showProjectToast(t.batchAutoAction.errors.presetNotFound);
          return false;
        }
        await access.flushEdits();
        const latest = projectAccessRef.current;
        if (request.signal?.aborted || !latest?.ready || latest.canvasId !== canvas.id) return false;
        if (format === 'lumina') {
          const { LuminaProjectEngine } = await import('./engine/LuminaProjectEngine');
          const result = await LuminaProjectEngine.saveProject(projectCanvas(canvas, latest), latest.readExportLayers(), latest.readLayers, {
            saveAs: true, preferredFormat: 'lumina', fastAccess: latest,
          });
          return result.saved;
        }
        const [
          { ExportEngine },
          { encodeItemsWithBatchConfig, getExtensionForBatchFormat, sanitizeExportFilenameSegment },
          { createDefaultExportImageOptions },
          { DEFAULT_EXPORT_PROTECTION },
          { loadPaperTexture },
          { normalizeIccEmbedValue, resolveIccEmbedChoice },
        ] = await Promise.all([
          import('./engine/ExportEngine'),
          import('./engine/batchExport'),
          import('./components/ExportImageSettingsPanel'),
          import('./engine/exportWatermark'),
          import('./engine/paperTexture'),
          import('./components/phase8Ui'),
        ]);
        const extension = getExtensionForBatchFormat(format);
        const filename = `${sanitizeExportFilenameSegment(canvas.title, 'export')}.${extension}`;
        const defaults = createDefaultExportImageOptions(canvas.width, canvas.height, canvas.dpi ?? 300, format === 'transparent_png');
        const imageOpts = preset ? {
          ...preset.imageOpts, transparent: format === 'transparent_png' || preset.imageOpts.transparent,
        } : defaults;
        const softProof = getSoftProofStore();
        await softProof.ready();
        const profiles = softProof.listRgbEmbedProfiles();
        const icc = resolveIccEmbedChoice(normalizeIccEmbedValue(preset?.iccChoice, profiles), profiles);
        const current = projectAccessRef.current;
        if (request.signal?.aborted || !current?.ready || current.canvasId !== canvas.id) return false;
        const { blob } = await encodeItemsWithBatchConfig({
          canvas, items: await current.readLayers(), filename,
          config: {
            format, imageOpts, bakePaper: preset?.bakePaper ?? false, paperTexture: loadPaperTexture(canvas.id),
            icc, cmykOpts: preset?.cmykOpts, protection: preset?.protection ?? DEFAULT_EXPORT_PROTECTION,
            namingTemplate: '{canvas}',
          },
        });
        if (request.signal?.aborted || projectAccessRef.current?.canvasId !== canvas.id) return false;
        return (await ExportEngine.saveExportBlob(blob, filename, { extension, title: t.export.chooseSaveLocation })).saved;
      };
      void exportArtwork().then((saved) => request.complete?.(saved), (error) => {
        console.warn('[AutoAction] Export failed:', error);
        showProjectToast(t.autoActions.errors.export_failed);
        request.complete?.(false);
      });
    };
    window.addEventListener('atelier:auto-action-export-preset', handleExportPreset);
    return () => window.removeEventListener('atelier:auto-action-export-preset', handleExportPreset);
  }, [currentCanvas, roomLocked, showGateway, showProjectToast, t]);

  const handleReadCanvasForBatch = async (canvasId: string) => {
    const { decodeSnapshotToLayerCanvases } = await import('./engine/batchExport');
    const detail = OfflineSessionStore.isOfflineCanvas(canvasId)
      ? await OfflineSessionStore.getCanvas(canvasId)
      : await ApiService.getCanvas(canvasId);
    const snap = OfflineSessionStore.isOfflineCanvas(canvasId)
      ? await OfflineSessionStore.getSnapshot(canvasId)
      : await ApiService.getCanvasSnapshot(canvasId);
    const snapshotLayers = snap?.bundle?.layers ?? snap?.layers ?? [];
    const items = decodeSnapshotToLayerCanvases(detail.canvas, detail.layers, snapshotLayers);
    return {
      canvas: detail.canvas,
      layers: detail.layers,
      items,
    };
  };

  const handleSaveLuminaProject = (
    saveAs = false,
    extra?: { targetFilePath?: string; defaultName?: string; packedCopy?: boolean },
  ): Promise<boolean> => {
    if (!currentCanvas || showGateway || roomLocked) return Promise.resolve(false);
    if (savingProjectRef.current) return savingProjectRef.current;
    if (canvasBusyLock.isLocked()) return Promise.resolve(false);
    const access = projectAccessRef.current;
    if (!access?.ready || access.canvasId !== currentCanvas.id) {
      showProjectToast(t.navbar.projectLoading);
      return Promise.resolve(false);
    }
    const existingPath = OfflineSessionStore.getCanvasFilePath(currentCanvas.id);
    const initialFormat = detectProjectSaveFormat(existingPath);
    // PSD and ORA cannot hold 3D layers: say so the first time this canvas is saved as one
    const confirm3D = async (format: string): Promise<boolean> => {
      const kind = export3DKind(format), key = `${currentCanvas.id}:${format}`;
      if (!kind || told3DRef.current.has(key)) return true;
      if (!await confirm3DExport(layers, kind, t)) return false;
      told3DRef.current.add(key);
      return true;
    };
    const target = extra?.targetFilePath ?? (saveAs ? null : existingPath);
    const targetKey = target ? `${currentCanvas.id}:${detectProjectSaveFormat(target)}` : null;
    if (target && targetKey && !told3DRef.current.has(targetKey) && export3DKind(detectProjectSaveFormat(target))
      && layers.some((l) => l.layerType === 'scene3d')) {
      asking3DRef.current ??= confirm3D(detectProjectSaveFormat(target)).finally(() => { asking3DRef.current = null; });
      return asking3DRef.current.then((go) => {
        if (go) told3DRef.current.add(targetKey);
        return go ? saveRef.current(saveAs, extra) : false;
      });
    }
    const saveFormatLabels = { lumina: '專案', luminaproj: '動畫專案', psd: 'PSD', ora: 'ORA' };
    const initialFormatLabel = saveFormatLabels[initialFormat];
    const savingLabel = `⏳ 正在${saveAs ? '另存' : '儲存'}${initialFormatLabel}「${currentCanvas.title}」`;
    showProjectToast(`${savingLabel}…`, true);
    let lastStage = 'prepare';
    let lastProgressAt = performance.now();
    const canvasId = currentCanvas.id;
    let startRev = dirtyRevRef.current.get(canvasId) ?? 0;
    let editsInFile = 0;
    const saveBusy = canvasBusyLock.acquire({
      reason: 'export-critical',
      messageKey: 'exportSave',
      progress: 0,
      detail: currentCanvas.title,
      timeoutMs: 60_000,
    });
    const job = (async (): Promise<boolean> => {
      const { LuminaProjectEngine } = await import('./engine/LuminaProjectEngine');
      const res = await LuminaProjectEngine.saveProject(
        projectCanvas(currentCanvas, access),
        layers,
        access.readLayers,
        {
          saveAs,
          ...extra,
          fastAccess: access,
          confirmFormat: confirm3D,
          prepare: async () => {
            await access.flushEdits();
            if (projectAccessRef.current?.canvasId !== access.canvasId) throw new Error(t.navbar.projectLoading);
            startRev = dirtyRevRef.current.get(canvasId) ?? startRev;
            editsInFile = backupReminder.state(canvasId)?.edits ?? 0;
          },
          onProgress: ({ stage, done, total, percent }) => {
            const now = performance.now();
            if (stage === lastStage && now - lastProgressAt < 120) return;
            lastStage = stage;
            lastProgressAt = now;
            let label: string | undefined;
            switch (stage) {
              case 'layers':
                label = `${savingLabel}（圖層 ${done}/${total}）…`;
                showProjectToast(label, true);
                break;
              case 'preview':
                label = '⏳ 正在產生預覽合成…';
                showProjectToast(label, true);
                break;
              case 'zip':
                label = initialFormat === 'psd' && !saveAs
                  ? `⏳ 正在編碼 PSD（${percent}%）…`
                  : `⏳ 正在封裝檔案（${percent}%）…`;
                showProjectToast(label, true);
                break;
              case 'write':
                label = percent > 0 ? `⏳ 正在寫入磁碟（${percent}%）…` : '⏳ 正在寫入磁碟…';
                showProjectToast(label, true);
                break;
            }
            saveBusy.update({
              progress: Number.isFinite(percent) ? percent : null,
              detail: currentCanvas.title,
            });
            workspaceRuntimeStore.setSaveProgress({
              active: true,
              stage,
              done,
              total,
              percent,
              label,
            });
          },
        }
      );
      workspaceRuntimeStore.setSaveProgress(null);
      if (res.saved && res.copy) {
        showProjectToast(`✅ ${t.shots.packed}：${res.filePath || res.filename || currentCanvas.title}`);
        return true;
      }
      if (res.saved) {
        if (res.filePath) openedProjectPathByCanvasIdRef.current.set(canvasId, res.filePath);
        markCanvasClean(canvasId, startRev);
        if (isFixedWebApp() && (res.format ?? 'lumina').startsWith('lumina')) backupReminder.noteBackup(canvasId, editsInFile);
        if (res.previewDataUrl) {
          handleCanvasThumbnail(canvasId, res.previewDataUrl);
        }
        const savedLabel = saveFormatLabels[res.format ?? 'lumina'];
        const historyNote = res.history && !res.history.written
          ? t.navbar.projectHistoryOmitted
          : res.history?.thinned
          ? t.navbar.projectHistoryThinned
          : '';
        const snapshotNote = res.snapshotsLeftOut ? t.navbar.projectSnapshotsLeftOut.replace('{count}', String(res.snapshotsLeftOut)) : '';
        showProjectToast(`✅ 已儲存${savedLabel}：${res.filePath || res.filename || currentCanvas.title}${historyNote}${snapshotNote}`);
        return true;
      }
      showProjectToast(null);
      return false;
    })().catch((error: unknown) => {
      workspaceRuntimeStore.setSaveProgress(null);
      showProjectToast(null);
      const folderCode = (error as { code?: string } | null)?.code;
      const message = folderCode === 'locked' && (error as { sameComputer?: boolean }).sameComputer
        ? t.shots.folderLockedHere
        : folderCode === 'locked'
        ? t.shots.folderLocked.replace('{host}', String((error as { detail?: string }).detail || ''))
        : folderCode === 'not-project-folder'
        ? t.shots.folderNotProject
        : error instanceof Error ? error.message : t.navbar.projectSaveFailed;
      void atelierAlert(message, { tone: 'danger' });
      return false;
    }).finally(() => {
      saveBusy.release();
      savingProjectRef.current = null;
    });
    savingProjectRef.current = job;
    return job;
  };

  // Save Incremental Version (Ctrl+Alt+Shift+S): 畫作_001.lumina → 畫作_002.lumina next to the current file,
  // no dialog, and later saves go to the new file. Without a file yet (or on the web / Android, which can't
  // name a sibling file) it opens Save As with the next name filled in.
  const handleSaveIncremental = async (): Promise<boolean> => {
    if (!currentCanvas || savingProjectRef.current) return false;
    const existingPath = OfflineSessionStore.getCanvasFilePath(currentCanvas.id);
    const desktop = (window as any).atelierDesktop;
    if (existingPath && desktop?.nextIncrementalSavePath) {
      const next = await desktop.nextIncrementalSavePath(existingPath).catch(() => null);
      if (next?.ok && next.filePath) return handleSaveLuminaProject(false, { targetFilePath: next.filePath });
    }
    const currentName = existingPath?.split(/[\\/]/).pop() || `${currentCanvas.title || 'artwork'}.lumina`;
    return handleSaveLuminaProject(true, { defaultName: nextIncrementalName(currentName) });
  };

  const readStorageInfo = async () => {
    const desktop = (window as any).atelierDesktop ?? (window as any).atelierMobile;
    const desktopFolder = await desktop?.getStorageDirectory?.().catch(() => undefined);
    const defaultAutosaveDir = await desktop?.autosave?.getDefaultDir?.().catch(() => undefined);
    const configured = getAutoSaveSettings().directory;
    setStorageInfo({ desktopFolder, autosaveDir: configured || defaultAutosaveDir });
  };

  // Periodic background auto-save to the configured desktop auto-save directory (non-destructive .lumina backup)
  /** 動畫專案 autosave: each shot's last packed files, so unchanged shots are not packed again */
  const shotAutosaveCacheRef = useRef(new Map<string, import('./engine/shotProjectFile').ShotPackCache>());
  const runAutoSaveRef = useRef<() => Promise<void>>(async () => {});
  runAutoSaveRef.current = async () => {
    const cfg = getAutoSaveSettings();
    if (!cfg.enabled || autoSavingRef.current || savingProjectRef.current) return;
    if (!currentCanvas || showGateway || roomLocked) return;
    const access = projectAccessRef.current;
    if (!access?.ready || access.canvasId !== currentCanvas.id) return;
    const canvasId = currentCanvas.id;
    const dirtyRev = dirtyRevRef.current.get(canvasId) ?? 0;
    const lastAutoRev = autoSavedRevRef.current.get(canvasId) ?? 0;
    if (dirtyRev <= lastAutoRev) return;
    if (access.isActivelyDrawing()) return;
    const desktopAutosave = (window as any).atelierDesktop?.autosave;
    if (!desktopAutosave?.writeBackup) {
      await OfflineSessionStore.flushPendingWrites().catch(() => {});
      autoSavedRevRef.current.set(canvasId, dirtyRev);
      return;
    }
    autoSavingRef.current = true;
    try {
      await access.flushEdits();
      if (projectAccessRef.current?.canvasId !== canvasId) return;
      const revSnapshot = dirtyRevRef.current.get(canvasId) ?? dirtyRev;
      const { LuminaProjectEngine, LUMINA_APP_VERSION } = await import('./engine/LuminaProjectEngine');
      const exportLayers = access.readExportLayers?.() ?? layers;
      // 動畫專案: one autosave folder per canvas, only the shots that changed are packed and written
      if (shotFoldersOf(exportLayers).length && desktopAutosave.writeShotFolder) {
        const { saveShotFolder } = await import('./engine/shotProjectFile');
        const [{ StoryboardStore }, { layerCompsMeta }] = await Promise.all([
          import('./services/storyboardStore'), import('./engine/layerCompsStore'),
        ]);
        const folderName = buildAutoSaveFilename(currentCanvas.title, canvasId).replace(/\.autosave\.lumina$/i, '.autosave-project');
        const directory = cfg.directory || undefined;
        let cache = shotAutosaveCacheRef.current.get(canvasId);
        if (!cache) shotAutosaveCacheRef.current.set(canvasId, (cache = new Map()));
        const versions = access.getLayerVersions?.() ?? {};
        const common = JSON.stringify([
          currentCanvas.title, currentCanvas.width, currentCanvas.height, currentCanvas.bgColor, LUMINA_APP_VERSION,
          layerCompsMeta(canvasId), loadCanvasGrid(canvasId), loadCanvasRuler(canvasId), await StoryboardStore.load(canvasId).catch(() => null),
        ]);
        const { parts } = await LuminaProjectEngine.shotPackParts(currentCanvas);
        const res = await saveShotFolder({
          canvas: projectCanvas(currentCanvas, access), layers: exportLayers, getLayerCanvases: access.readLayers,
          ...parts,
          appVersion: LUMINA_APP_VERSION, createdAt: currentCanvas.createdAt,
          projectPath: 'project.json',
          desktop: {
            shotFolderDigests: () => desktopAutosave.shotFolderDigests({ directory, folderName }),
            writeShotFolder: (payload: unknown) => desktopAutosave.writeShotFolder({ ...(payload as object), directory, folderName }),
          },
          reuse: {
            cache,
            // Unchanged when its layers (props and meta), their pixel versions and their vector strokes are
            signatureOf: (sub) => {
              // Pixel versions are only known when the engine reports them; without them, always pack
              if (!Object.keys(versions).length) return null;
              return JSON.stringify([common, sub, sub.map((l) => [versions[l.id] ?? -1, l.layerType === 'vector' ? access.readVectorStrokes?.(l.id) ?? null : null])]);
            },
          },
        });
        if (res.saved) {
          autoSavedRevRef.current.set(canvasId, Math.max(autoSavedRevRef.current.get(canvasId) ?? 0, revSnapshot));
          showProjectToast(`💾 ${t.shots.autosaved.replace('{written}', String(res.written)).replace('{total}', String(res.total))}`);
        }
        return;
      }
      const packed = await LuminaProjectEngine.packProject(
        projectCanvas(currentCanvas, access),
        access.readExportLayers?.() ?? layers,
        access.readLayers,
        undefined,
        access
      );
      const fileName = buildAutoSaveFilename(currentCanvas.title, canvasId);
      const res = await desktopAutosave.writeBackup({
        directory: cfg.directory || undefined,
        fileName,
        data: packed.uint8,
      });
      if (res?.saved) {
        autoSavedRevRef.current.set(canvasId, Math.max(autoSavedRevRef.current.get(canvasId) ?? 0, revSnapshot));
        showProjectToast(`💾 已自動備份：${String(res.filePath ?? fileName).split(/[/\\]/).pop()}`);
      }
    } catch (error) {
      console.warn('[AutoSave] Background backup failed:', error);
    } finally {
      autoSavingRef.current = false;
    }
  };
  useEffect(() => {
    if (!autoSaveSettings.enabled) return;
    const intervalMs = Math.max(1, autoSaveSettings.intervalMinutes) * 60_000;
    const timer = window.setInterval(() => {
      void runAutoSaveRef.current();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [autoSaveSettings.enabled, autoSaveSettings.intervalMinutes]);

  // P2P rooms auto-save like the server rooms: write the room canvas to this device every 30 s and
  // once more when the room ends, keeping it clean so closing never asks to save
  const flushP2PCanvas = useCallback(async (canvasId: string) => {
    const access = projectAccessRef.current;
    try {
      if (access?.ready && access.canvasId === canvasId && !access.isActivelyDrawing()) await access.flushEdits();
      await OfflineSessionStore.flushPendingWrites();
    } catch (error) {
      console.warn('[P2P AutoSave] flush failed:', error);
    }
    markCanvasClean(canvasId);
  }, [markCanvasClean]);
  const lastP2PCanvasRef = useRef<string | null>(null);
  useEffect(() => {
    const ended = endedP2PCanvas(lastP2PCanvasRef.current, p2pCanvasId);
    lastP2PCanvasRef.current = p2pCanvasId;
    if (ended) void flushP2PCanvas(ended);
    if (!p2pCanvasId) return;
    markCanvasClean(p2pCanvasId);
    showProjectToast(`💾 ${t.roomPlus.p2pAutoSaved}`);
    const timer = window.setInterval(() => { void flushP2PCanvas(p2pCanvasId); }, P2P_AUTOSAVE_INTERVAL_MS);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the room canvas changes
  }, [p2pCanvasId, flushP2PCanvas, markCanvasClean]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (!currentCanvas || showGateway) {
      document.title = 'Lumina Drift';
      return;
    }
    const prefix = !isServerAutoSavedCanvas(currentCanvas.id) && dirtyCanvasIds.has(currentCanvas.id) ? '* ' : '';
    document.title = `${prefix}${currentCanvas.title} - Lumina Drift`;
  }, [currentCanvas?.id, currentCanvas?.title, showGateway, dirtyCanvasIds, isServerAutoSavedCanvas]);

  const flushCanvasWritesRef = useRef(flushCanvasWrites);
  flushCanvasWritesRef.current = flushCanvasWrites;
  const flushAndPrepareClose = useCallback(async () => {
    await OfflineSessionStore.flushPendingWrites();
    await flushCanvasWrites();
    sessionJournal.markClean();
  }, [flushCanvasWrites]);

  useEffect(() => {
    webAppStore.storeWork = async () => {
      await projectAccessRef.current?.flushEdits();
      await flushAndPrepareClose();
    };
  }, [flushAndPrepareClose]);

  // Crash recovery: note what is being worked on, and say what came back after a start that follows a crash
  const [crashRecovery, setCrashRecovery] = useState<{ canvases: RecoveredCanvas[]; forget: () => void } | null>(null);
  useEffect(() => OfflineSessionStore.subscribeEdits((id) => sessionJournal.noteEdit(id)), []);
  useEffect(() => isFixedWebApp() ? OfflineSessionStore.subscribeEdits((id) => backupReminder.noteEdit(id)) : undefined, []);
  useEffect(() => {
    let alive = true;
    void (async () => {
      const { canvasIds, forget } = await sessionJournal.findCrashed();
      const found: RecoveredCanvas[] = [];
      for (const id of canvasIds) {
        const saved = await OfflineSessionStore.getSavedInfo(id);
        if (saved) found.push({ id, ...saved, thumbnail: await OfflineSessionStore.getThumbnail(id) });
      }
      if (!alive) return;
      if (found.length === 0) {
        forget();
        return;
      }
      found.sort((a, b) => b.updatedAt - a.updatedAt);
      for (const c of found) {
        // The project file is older than what was just restored, so closing has to ask again
        if (OfflineSessionStore.getCanvasFilePath(c.id)) markCanvasDirty(c.id);
      }
      setCrashRecovery({ canvases: found, forget });
    })().catch((err) => console.warn('[Recovery] Could not check the last session:', err));
    return () => { alive = false; };
  }, [markCanvasDirty]);
  const closeCrashRecovery = () => {
    crashRecovery?.forget();
    setCrashRecovery(null);
  };

  const showGatewayRef = useRef(showGateway);
  showGatewayRef.current = showGateway;
  const handleSaveLuminaProjectRef = useRef(handleSaveLuminaProject);
  handleSaveLuminaProjectRef.current = handleSaveLuminaProject;
  const closeSaveRef = useRef<() => Promise<'close' | 'cancel'>>(async () => 'close');
  closeSaveRef.current = async (): Promise<'close' | 'cancel'> => {
    if (savingProjectRef.current) await savingProjectRef.current;
    const access = projectAccessRef.current;
    const editable = !showGateway && !roomLocked && Boolean(currentCanvas) && access?.canvasId === currentCanvas?.id;
    if (editable && access) {
      await access.flushEdits();
    }
    const dirtyTitles: string[] = [];
    if (currentCanvas && isCanvasDirty(currentCanvas.id)) {
      dirtyTitles.push(currentCanvas.title || '未命名畫布');
    }
    for (const c of canvases) {
      if (c.id !== currentCanvas?.id && isCanvasDirty(c.id)) {
        dirtyTitles.push(c.title || '未命名畫布');
      }
    }
    if (dirtyTitles.length === 0) {
      await flushAndPrepareClose();
      return 'close';
    }
    return new Promise<'close' | 'cancel'>((resolve) => {
      setUnsavedClosePrompt({ titles: dirtyTitles, saving: false, resolve });
    });
  };
  useEffect(() => {
    const desktop = (window as any).atelierDesktop ?? (window as any).atelierMobile;
    const unsubscribe = desktop?.onBeforeClose?.(() => closeSaveRef.current());
    const flush = () => void OfflineSessionStore.flushPendingWrites().catch(console.error);
    // A phone may end a paused app at any time, and a closing tab gets no other notice: neither is a crash
    const leave = () => {
      flush();
      sessionJournal.markClean();
    };
    const onVisibility = () => {
      if (!document.hidden) return;
      flush();
      // A browser on a phone ends the page that holds the most first: give back what can be made again
      if (isFixedWebApp() && detectConstrainedDevice().isMobileOrTablet) dispatchMemoryPressure({ trimHistory: false, source: 'web-hidden' });
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      flush();
      void projectAccessRef.current?.flushEdits?.().catch(() => {});
      void flushCanvasWritesRef.current().catch(() => {});
      if ((window as any).atelierDesktop?.isElectron || webAppStore.isReloading) return;
      let hasUnsaved = false;
      for (const [id, rev] of dirtyRevRef.current.entries()) {
        if (!isServerAutoSavedCanvas(id) && rev > (savedRevRef.current.get(id) ?? 0)) {
          hasUnsaved = true;
          break;
        }
      }
      if (hasUnsaved) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', leave);
    // Android MainActivity#onPause: flush offline writes before the process can be frozen.
    window.addEventListener('lumina-app-pause', leave);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      unsubscribe?.();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('lumina-app-pause', leave);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, []);

  const handleLoadLuminaData = useCallback(
    async (
      data: Blob | ArrayBuffer | Uint8Array | null,
      filePath?: string,
      locally = false,
      parsedLumina?: import('./engine/LuminaProjectEngine').NativeParsedLuminaInput,
    ) => {
      if (importingLumina.current || canvasBusyLock.hasReason('project-open')) return;
      importingLumina.current = true;
      const file = data instanceof File ? data : undefined;
      const initialName = ((file?.name || filePath)?.split(/[/\\]/).pop() || '專案檔').trim();
      const cover = () => canvasBusyLock.acquire({
        reason: 'project-open',
        messageKey: 'projectOpen',
        progress: 5,
        detail: initialName,
        timeoutMs: 45_000,
      });
      let openBusy = cover();
      try {
        const offline = OfflineSessionStore.isOfflineMode();
        const collaborative = !OfflineSessionStore.canUseOfflineMode() || (!locally && !showGateway && !offline);
        const { atelierDesktop } = window as Window & {
          atelierDesktop?: {
            getPathForFile?: (file: File) => string | Promise<string>;
            readParsedLuminaFile?: (path: string) => Promise<import('./engine/LuminaProjectEngine').NativeParsedLuminaInput | null>;
          };
        };
        if (file && !filePath) {
          filePath = await atelierDesktop?.getPathForFile?.(file) || (file as File & { path?: string }).path;
        }
        // Fast native `.lumina` parse on Electron drag-and-drop (avoids renderer JSZip + WebCrypto SHA-256)
        if (!parsedLumina && filePath && /\.lumina$/i.test(filePath) && atelierDesktop?.readParsedLuminaFile) {
          parsedLumina = (await atelierDesktop.readParsedLuminaFile(filePath).catch(() => null)) ?? undefined;
        }
        const picked = data;
        let incomingFingerprint: string | null = parsedLumina?.fingerprint ?? null;
        let fingerprintLater: Promise<string | null> | null = null;
        let changedElsewhereNotice: string | null = null;
        let putAwayCanvasId: string | null = null;
        if (!collaborative && filePath) {
          const openCandidates = offline && canvasesRef.current.length > 0
            ? canvasesRef.current.filter((canvas) => canvas.id.startsWith('local_') && !closedOfflineTabsRef.current.has(canvas.id))
            : filterVisibleOfflineCanvases(await OfflineSessionStore.listCanvases(), closedOfflineTabsRef.current);
          const existing = findOpenCanvasByFilePath(openCandidates, filePath, (id) =>
            openedProjectPathByCanvasIdRef.current.get(id) ?? OfflineSessionStore.getCanvasFilePath(id),
          );
          if (!incomingFingerprint && data) {
            if (existing) incomingFingerprint = await projectFileFingerprint(data);
            // Only noted with the new tab: worked out beside the rest instead of before it
            else {
              fingerprintLater = picked instanceof Blob
                ? import('./engine/projectIoWorkerClient').then(({ projectIoWorkerClient }) => projectIoWorkerClient.fingerprint(picked))
                : projectFileFingerprint(data);
            }
          }
          if (existing && projectFileChangedElsewhere(OfflineSessionStore.getCanvasFileFingerprint(existing.id), incomingFingerprint)) {
            // The file was saved somewhere else since this tab last opened or saved it (another device, a
            // cloud sync folder): read it again. The older tab lets go of the path so its saves can't
            // overwrite the newer file; a tab with no unsaved work is put away, one with unsaved work stays.
            const keepOld = isCanvasDirty(existing.id);
            OfflineSessionStore.setCanvasFilePath(existing.id, null);
            openedProjectPathByCanvasIdRef.current.delete(existing.id);
            if (!keepOld) {
              putAwayCanvasId = existing.id;
              closedOfflineTabsRef.current.add(existing.id);
              saveClosedOfflineCanvasIds(closedOfflineTabsRef.current);
            }
            changedElsewhereNotice = (keepOld ? t.navbar.projectChangedElsewhereKeptOld : t.navbar.projectChangedElsewhereReloaded)
              .replace('{name}', existing.title);
          } else if (existing) {
            if (!OfflineSessionStore.isOfflineMode()) {
              clearActiveCanvas();
              OfflineSessionStore.setSessionMode('offline');
              reconnectServer('offline');
            }
            setCanvases(openCandidates);
            uncloseOfflineCanvas(existing.id);
            joinCanvas(existing.id);
            setShowGateway(false);
            showProjectToast(`📂 已切換至開啟中的畫布：${existing.title}`);
            return;
          }
        }
        const fileName = file?.name || filePath;
        const displayName = (fileName?.split(/[/\\]/).pop() || '專案檔').trim();
        openBusy.update({ messageKey: 'projectParse', progress: 15, detail: displayName });
        showProjectToast(`⏳ 正在解析「${displayName}」…`);
        const { LuminaProjectEngine } = await import('./engine/LuminaProjectEngine');
        let format: 'psd' | 'kra' | 'ora' | 'clip' | 'svg' | 'procreate' | 'lumina' | 'xdts-zip';
        let unpacked: import('./engine/LuminaProjectEngine').UnpackedLuminaProject;
        if (parsedLumina) {
          format = 'lumina';
          unpacked = await LuminaProjectEngine.unpackParsedLumina(parsedLumina, filePath);
        } else {
          if (!data) throw new Error('無法讀取專案檔內容');
          const { unpackSupportedProject } = await import('./engine/ExternalProjectImporter');
          const browserOraName = !(window as any).atelierMobile && detectProjectSaveFormat(fileName) === 'ora' ? fileName : undefined;
          const sourcePath = filePath || browserOraName;
          const res = await unpackSupportedProject(data, fileName, sourcePath);
          format = res.format;
          unpacked = res.project;
        }
        const { width: openWidth, height: openHeight } = unpacked.meta.canvas;
        if (saferCanvasSize(openWidth, openHeight)) {
          openBusy.release();
          if (!await atelierConfirm(t.webApp.bigBody, { title: `${t.webApp.bigOpenTitle} ${openWidth} × ${openHeight}`, confirmLabel: t.webApp.bigOpen })) return;
          openBusy = cover();
        }
        openBusy.update({
          messageKey: 'projectRestore', progress: 25, detail: unpacked.meta.canvas.title, picture: unpacked.previewDataUrl || undefined,
        });
        if (!collaborative && !OfflineSessionStore.isOfflineMode()) {
          clearActiveCanvas();
          OfflineSessionStore.setSessionMode('offline');
          reconnectServer('offline');
        }
        const group = currentCanvas?.group;
        let lastProgressAt = 0;
        const formatLabel = {
          psd: 'PSD',
          kra: 'KRA',
          ora: 'OpenRaster (.ora)',
          clip: 'CLIP (.clip)',
          svg: 'SVG (.svg)',
          procreate: '.procreate',
          lumina: '流光專案',
          'xdts-zip': `XDTS ${t.animation.exportInteropBundle}`,
        }[format];
        const restored = await LuminaProjectEngine.restoreToCanvas(
          unpacked,
          (done, total) => {
            // The busy cover is the only thing that says this: each step repainted the whole workspace,
            // thousands of times for a long animation
            const now = Date.now();
            if (done !== total && now - lastProgressAt < 150) return;
            lastProgressAt = now;
            openBusy.update({
              messageKey: 'projectRestore',
              progress: 25 + Math.round((done / Math.max(1, total)) * 60),
              detail: `${formatLabel} · ${unpacked.meta.canvas.title} (${done}/${total})`,
            });
          },
          {
            shareEditableLayers: collaborative,
            groupId: collaborative && group?.ownerId === user?.id ? group?.id : undefined,
          }
        );
        if (filePath) openedProjectPathByCanvasIdRef.current.set(restored.id, filePath);
        if (!collaborative && filePath) {
          const fp = incomingFingerprint ?? await (fingerprintLater ?? (data ? projectFileFingerprint(data) : null));
          OfflineSessionStore.setCanvasFileFingerprint(restored.id, fp);
        }
        uncloseOfflineCanvas(restored.id);
        uncloseOnlineCanvas(restored.id);
        if (unpacked.previewDataUrl) {
          handleCanvasThumbnail(restored.id, unpacked.previewDataUrl);
        }
        setCanvases((prev) => {
          const kept = prev.filter((c) => c.id !== restored.id && c.id !== putAwayCanvasId && (collaborative || c.id.startsWith('local_')));
          // On a fresh profile opened directly via file association, hide the untouched placeholder blank canvas tab
          if (!collaborative && locally && kept.length === 1) {
            const candidate = kept[0];
            const tel = OfflineSessionStore.getCanvasTelemetry(candidate.id);
            const hasPath = Boolean(OfflineSessionStore.getCanvasFilePath(candidate.id) || openedProjectPathByCanvasIdRef.current.get(candidate.id));
            if (!hasPath && !isCanvasDirty(candidate.id) && tel.strokeCount === 0 && (candidate.latestSeq ?? 0) <= 1) {
              closedOfflineTabsRef.current.add(candidate.id);
              saveClosedOfflineCanvasIds(closedOfflineTabsRef.current);
              return [restored];
            }
          }
          return [...kept, restored];
        });
        if (unpacked.layers.some((l) => l.meta?.animation || videoOf(l))) setAnimatedFileId(restored.id);
        joinCanvas(restored.id);
        setShowGateway(false);
        openBusy.update({ progress: 92, detail: restored.title });
        await fetchLayers(restored.id, null, () => false, false);
        openBusy.update({ progress: 100, detail: restored.title });
        markCanvasClean(restored.id);
        // It was just read from its file
        if (isFixedWebApp() && !collaborative && /\.lumina$/i.test(initialName)) backupReminder.noteBackup(restored.id);
        showProjectToast(
          changedElsewhereNotice
            ? changedElsewhereNotice
            : collaborative
            ? `📂 已匯入多人 ${formatLabel} 畫布：${restored.title}`
            : `📂 已開啟 ${formatLabel} 畫布：${restored.title}`
        );
        // PSD adjustment layers that could not be kept as they were: say which, once
        const notes = unpacked.adjustmentNotes;
        if (notes && (notes.skipped.length || notes.partial.length || notes.effects?.length)) {
          const lines = [
            ...(notes.skipped.length ? [t.navbar.psdAdjustmentSkipped, ...notes.skipped.map((n) => `・${n}`)] : []),
            ...(notes.partial.length ? [t.navbar.psdAdjustmentPartial, ...notes.partial.map((n) => `・${n}`)] : []),
            ...(notes.effects?.length ? [t.navbar.psdEffectsPartial, ...notes.effects.map((n) => `・${n}`)] : []),
          ];
          void atelierAlert(lines.join('\n'));
        }
        const clipSummary = unpacked.clipImportSummary;
        if (clipSummary?.linkedVideos?.length) setClipVideos({ canvasId: restored.id, filePath: filePath ?? undefined, videos: clipSummary.linkedVideos });
        if (clipSummary && (clipSummary.converted3d.length || clipSummary.rasterizedFallback.length
          || clipSummary.skipped.length || clipSummary.importedCameraTracks?.length || clipSummary.unusedCels?.length || (clipSummary.timelines?.length ?? 0) > 1)) {
          const { clipSummaryWithoutVideos, formatClipImportSummaryLines } = await import('./engine/clipProjectImporter');
          const lines = formatClipImportSummaryLines(clipSummaryWithoutVideos(clipSummary), t.navbar);
          if (lines.length) void atelierAlert(lines.join('\n'), { title: t.navbar.clipImportSummaryTitle });
        }
        const svgSummary = unpacked.svgImportSummary;
        if (svgSummary && (svgSummary.items.length || svgSummary.hasRasterReferenceLayer)) {
          const { formatSvgImportSummaryLines } = await import('./engine/svgVectorCodec');
          const lines = formatSvgImportSummaryLines(svgSummary, t.navbar);
          void atelierAlert(lines.join('\n'), { title: t.navbar.svgImportSummaryTitle });
        }
        const procreateSummary = unpacked.procreateImportSummary;
        if (procreateSummary && (procreateSummary.fallbackToThumbnail || procreateSummary.skipped.length > 0)) {
          const { formatProcreateImportSummaryLines } = await import('./engine/procreateImporter');
          const lines = formatProcreateImportSummaryLines(procreateSummary, t.navbar);
          void atelierAlert(lines.join('\n'), { title: t.navbar.procreateImportSummaryTitle });
        }
        const xdtsSummary = unpacked.xdtsImportSummary;
        if (xdtsSummary && (xdtsSummary.missingCels.length || xdtsSummary.warnings.length)) {
          const sections = [
            [t.navbar.xdtsMissingCels, xdtsSummary.missingCels],
            [t.navbar.xdtsWarnings, xdtsSummary.warnings],
          ] as const;
          const maxItemsPerSection = 8;
          const lines = sections.flatMap(([title, items]) => {
            if (!items.length) return [];
            const remaining = items.length - maxItemsPerSection;
            return [
              title,
              ...items.slice(0, maxItemsPerSection).map(item => `・${item}`),
              ...(remaining > 0 ? [`… (+${remaining})`] : []),
            ];
          });
          void atelierAlert(lines.join('\n'), { title: t.navbar.xdtsImportSummaryTitle });
        }
      } catch (err: any) {
        void atelierAlert(err?.message || '無法開啟專案檔（支援 .lumina / .psd / .kra / .clip / .svg / .ora / .procreate / XDTS .zip）', { tone: 'danger' });
      } finally {
        openBusy.release();
        importingLumina.current = false;
      }
    },
    [showGateway, currentCanvas?.group, user?.id, handleCanvasThumbnail, showProjectToast, isCanvasDirty, t]
  );

  const handleOpenLuminaProject = async () => {
    if (canvasBusyLock.isLocked()) return;
    const desktop = typeof window !== 'undefined' ? (window as any).atelierDesktop : undefined;
    if (desktop?.openLuminaFile) {
      const res = await desktop.openLuminaFile();
      if (res?.opened && (res.parsedLumina || res.data)) {
        await handleLoadLuminaData(res.data ?? null, res.filePath, false, res.parsedLumina);
      }
      return;
    }
    luminaInputRef.current?.click();
  };

  // Global keyboard shortcuts for Ctrl+S (Save .lumina), Ctrl+Shift+S (Save As .lumina), Ctrl+O (Open .lumina)
  const saveRef = useRef(handleSaveLuminaProject);
  saveRef.current = handleSaveLuminaProject;
  const saveIncrementalRef = useRef(handleSaveIncremental);
  saveIncrementalRef.current = handleSaveIncremental;
  const openRef = useRef(handleOpenLuminaProject);
  openRef.current = handleOpenLuminaProject;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (canvasBusyLock.isLocked()) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.altKey) {
        // Ctrl+Alt+Shift+S = save incremental (Ctrl+Alt+S without Shift stays the screentone toggle)
        if (e.shiftKey && e.code === 'KeyS') {
          e.preventDefault();
          if (!e.repeat) void saveIncrementalRef.current();
        }
        return;
      }
      const key = e.key.toLowerCase();
      if (key === 's') {
        e.preventDefault();
        if (!e.repeat) saveRef.current(e.shiftKey);
      } else if (key === 'o' && !e.shiftKey) {
        e.preventDefault();
        void openRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Project drag and drop and Electron file associations
  const loadLuminaRef = useRef(handleLoadLuminaData);
  loadLuminaRef.current = handleLoadLuminaData;
  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      if (canvasBusyLock.isLocked()) {
        if (Array.from(e.dataTransfer?.types ?? []).includes('Files')) {
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
        }
        return;
      }
      if (e.defaultPrevented || !Array.from(e.dataTransfer?.types ?? []).includes('Files')) return;
      if ((e.target as Element | null)?.closest?.('input[type="file"]')) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onDropCapture = (e: DragEvent) => {
      if (canvasBusyLock.isLocked()) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if ((e.target as Element | null)?.closest?.('[data-batch-migrate-modal]')) {
        e.preventDefault();
        return;
      }
      const files = Array.from(e.dataTransfer?.files ?? []);
      const projectFile = files.find((f) => isSupportedProjectFileName(f.name))
        ?? files.find((f) => /\.zip$/i.test(f.name));
      if (!projectFile) return;
      e.preventDefault();
      e.stopPropagation();
      void loadLuminaRef.current(projectFile);
    };
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDropCapture, true);
    (window as Window & { __debugBusyLock?: typeof canvasBusyLock }).__debugBusyLock = canvasBusyLock;

    const desktop = typeof window !== 'undefined' ? (window as any).atelierDesktop : undefined;
    let unsubElectronOpen: (() => void) | undefined;
    if (desktop?.consumePendingLumina) {
      desktop.consumePendingLumina().then((pending: any) => {
        if (pending?.parsedLumina || pending?.data) {
          void loadLuminaRef.current(pending.data ?? null, pending.filePath, true, pending.parsedLumina);
        }
      }).catch(() => {});
    }
    if (desktop?.onOpenLumina) {
      unsubElectronOpen = desktop.onOpenLumina((payload: any) => {
        if (payload?.parsedLumina || payload?.data) {
          void loadLuminaRef.current(payload.data ?? null, payload.filePath, true, payload.parsedLumina);
        }
      });
    }
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDropCapture, true);
      unsubElectronOpen?.();
    };
  }, []);

  const replaySeedParticipants = useMemo(() => {
    const byId = new Map<string, { userId: string; displayName?: string | null; avatarUrl?: string | null }>();
    for (const m of offlineMembers) {
      byId.set(m.userId, { userId: m.userId, displayName: m.displayName });
    }
    for (const m of members) {
      byId.set(m.userId, { userId: m.userId, displayName: m.displayName, avatarUrl: m.avatarUrl ?? null });
    }
    if (user?.id) {
      byId.set(user.id, {
        userId: user.id,
        displayName: user.displayName || user.username,
        avatarUrl: user.avatarUrl ?? null,
      });
    }
    return Array.from(byId.values());
  }, [offlineMembers, members, user]);

  const openCommandPalette = useCallback(() => {
    if (!canvasBusyLock.isLocked() && !commandPaletteBridgeRef.current?.getState().isBusy) setCommandPaletteOpen(true);
  }, []);
  useEffect(() => {
    if (paletteBusyLocked || showGateway) closeCommandPalette();
  }, [paletteBusyLocked, showGateway, closeCommandPalette]);
  useEffect(() => {
    if (showGateway) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.defaultPrevented || ev.isComposing || ev.keyCode === 229 || !isCommandPaletteShortcut(ev)) return;
      const fromPalette = commandPaletteOpen && ev.target instanceof Element
        && Boolean(ev.target.closest('[data-atelier-dialog="command-palette"]'));
      const isBusy = canvasBusyLock.isLocked() || Boolean(commandPaletteBridgeRef.current?.getState().isBusy);
      if (!canOpenCommandPalette({ isBusy, target: fromPalette ? undefined : ev.target })) return;
      ev.preventDefault();
      if (!ev.repeat) setCommandPaletteOpen((open) => !open);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [commandPaletteOpen, showGateway]);

  const [canvasPaletteState, setCanvasPaletteState] = useState<ReturnType<typeof readCanvasPaletteState>>(null);
  const canvasPaletteSnapshotRef = useRef(canvasPaletteState);
  useLayoutEffect(() => {
    if (!commandPaletteOpen) return;
    // Selection, permissions and playback can change through the workspace's refs.
    const refresh = () => {
      const next = readCanvasPaletteState(commandPaletteBridgeRef.current);
      if (next?.isBusy) closeCommandPalette();
      const previous = canvasPaletteSnapshotRef.current;
      if (next === previous || (next && previous && Object.entries(next).every(
        ([key, value]) => previous[key as keyof typeof next] === value,
      ))) return;
      canvasPaletteSnapshotRef.current = next;
      setCanvasPaletteState(next);
    };
    refresh();
    const interval = window.setInterval(refresh, 50);
    return () => window.clearInterval(interval);
  }, [commandPaletteOpen, currentCanvas?.id, activeLayer, layers, roomLocked, closeCommandPalette]);

  const paletteHasCanvas = Boolean(currentCanvas && !roomLocked);
  const paletteIsOffline = OfflineSessionStore.isOfflineMode();
  const paletteIsViewer = Boolean(currentCanvas && !OfflineSessionStore.isOfflineCanvas(currentCanvas.id)
    && isCanvasViewerForUser({ user, isGuest, members, canvasOwnerId: currentCanvas.ownerId }));
  const paletteContext = useMemo<CommandPaletteContext>(() => ({
    hasCanvas: paletteHasCanvas,
    isOffline: paletteIsOffline,
    isReadOnly: Boolean(isGuest || paletteIsViewer || roomLocked),
    isBusy: paletteBusyLocked || Boolean(canvasPaletteState?.isBusy),
    hasActiveLayer: Boolean(canvasPaletteState?.hasActiveLayer),
    canEditActiveLayer: Boolean(canvasPaletteState?.canEditActiveLayer),
    canManageLayers: Boolean(canvasPaletteState?.canManageLayers),
    hasSelection: Boolean(canvasPaletteState?.hasSelection),
  }), [paletteHasCanvas, paletteIsOffline, isGuest, paletteIsViewer, roomLocked, paletteBusyLocked, canvasPaletteState]);

  const openBatchAutoAction = useCallback((request?: { actionId?: string; mode?: 'layers' | 'files' }) => {
    const bridge = commandPaletteBridgeRef.current;
    if (canvasBusyLock.isLocked() || bridge?.getState().isBusy) return;
    const selection = bridge?.getBatchLayerTargets();
    setBatchAutoActionState((state) => state.open ? state : {
      open: true, actionId: request?.actionId, mode: request?.mode,
      canvasId: currentCanvas?.id, selection,
    });
  }, [currentCanvas?.id]);
  useEffect(() => {
    const open = (event: Event) => openBatchAutoAction((event as CustomEvent<{
      actionId?: string;
      mode?: 'layers' | 'files';
    }>).detail);
    window.addEventListener('atelier:open-batch-auto-action', open);
    return () => window.removeEventListener('atelier:open-batch-auto-action', open);
  }, [openBatchAutoAction]);

  const commandPaletteItems = useMemo(() => {
    if (!commandPaletteOpen) return [];
    const coreCommands: CommandPaletteItem[] = [];
    const add = (
      id: CommandPaletteCoreCommandId,
      category: CommandPaletteItem['category'],
      run: CommandPaletteItem['run'],
      options?: Omit<CommandPaletteItem, 'id' | 'category' | 'label' | 'categoryLabel' | 'run'>,
    ) => {
      coreCommands.push({
        id: category + ':' + id,
        category,
        categoryLabel: t.commandPalette.categories[category],
        label: t.commandPalette.commands[id].label,
        run,
        ...options,
      });
    };
    const callCanvas = (command: Exclude<keyof CanvasCommandPaletteBridge,
      'getState' | 'getAvailability' | 'getBatchLayerTargets' | 'runBatchLayers' | 'openFilter' | 'createAdjustment' | 'togglePanel'>) => () => {
      const bridge = commandPaletteBridgeRef.current;
      if (bridge && !bridge.getState().isBusy) bridge[command]();
    };
    const requiresCanvas = { requiresCanvas: true };
    const canvasReady = { ...requiresCanvas, disabled: !canvasPaletteState };
    const editableCanvas = { ...canvasReady, requiresEditable: true };
    const managedLayer = { ...editableCanvas, requiresActiveLayer: true, requiresManageLayer: true };
    const selection = { ...canvasReady, requiresSelection: true };
    const onlineRoom = { ...requiresCanvas, onlineOnly: true };

    add('newCanvas', 'file', () => setIsCreateModalOpen(true));
    add('openProject', 'file', () => openRef.current(), { shortcut: 'Ctrl+O' });
    add('saveProject', 'file', () => { void saveRef.current(false); }, { ...canvasReady, shortcut: 'Ctrl+S' });
    add('saveAs', 'file', () => { void saveRef.current(true); }, { ...canvasReady, shortcut: 'Ctrl+Shift+S' });
    add('saveIncremental', 'file', () => { void saveIncrementalRef.current(); }, { ...canvasReady, shortcut: 'Ctrl+Alt+Shift+S' });
    add('exportArtwork', 'file', () => setIsExportModalOpen(true), canvasReady);
    add('batchMigrateProjects', 'file', () => setBatchMigrateOpen(true));
    add('canvasSnapshots', 'canvas', dispatchOpenCanvasSnapshots, canvasReady);
    if (!hasSoloFolders) add('startPages', 'canvas', dispatchStartPages, editableCanvas);
    add('resizeCanvas', 'canvas', () => setResizeRequest((n) => n + 1), {
      ...editableCanvas, disabled: !canvasPaletteState?.canResizeCanvas,
    });
    add('undo', 'canvas', callCanvas('undo'), { ...editableCanvas, disabled: !canvasPaletteState?.canUndo, shortcut: 'Ctrl+Z' });
    add('redo', 'canvas', callCanvas('redo'), { ...editableCanvas, disabled: !canvasPaletteState?.canRedo, shortcut: 'Ctrl+Shift+Z' });
    add('flipHorizontalView', 'view', callCanvas('flipHorizontalView'), canvasReady);
    add('fitToScreen', 'view', callCanvas('fitToScreen'), canvasReady);
    add('zoomIn', 'view', callCanvas('zoomIn'), canvasReady);
    add('zoomOut', 'view', callCanvas('zoomOut'), canvasReady);
    add('toggleSeamlessTile', 'view', toggleWrapAround, { ...canvasReady, active: wrapAroundEnabled });
    add('toggleGrayscaleView', 'view', () => { toggleGrayscaleView(); }, { ...canvasReady, active: grayscaleView });
    add('toggleGrayscaleColorWheel', 'view', () => { saveColorWheelLayout({ grayscale: !getColorWheelLayout().grayscale }); }, {
      active: colorWheelGray,
    });
    add('timeLapse', 'view', () => setIsReplayModalOpen(true), requiresCanvas);
    add('managePlugins', 'workspace', () => setIsPluginManagerOpen(true));
    add('openSettings', 'workspace', () => { setSettingsTab(undefined); setIsSettingsModalOpen(true); });
    add('openHelp', 'workspace', () => { setHelpQuery(''); setIsHelpOpen(true); }, { shortcut: 'F1' });
    add('addRasterLayer', 'layer', callCanvas('addRasterLayer'), editableCanvas);
    add('addVectorLayer', 'layer', callCanvas('addVectorLayer'), editableCanvas);
    add('duplicateLayer', 'layer', callCanvas('duplicateLayer'), {
      ...editableCanvas, requiresActiveLayer: true, disabled: !canvasPaletteState?.canDuplicateLayer,
    });
    add('mergeLayerDown', 'layer', callCanvas('mergeLayerDown'), { ...managedLayer, disabled: !canvasPaletteState?.canMergeLayerDown });
    add('deleteLayer', 'layer', callCanvas('deleteLayer'), { ...managedLayer, disabled: !canvasPaletteState?.canDeleteLayer });
    add('renameLayer', 'layer', callCanvas('renameLayer'), { ...managedLayer, disabled: !canvasPaletteState?.canRenameLayer, shortcut: 'F2' });
    add('groupSelectedLayers', 'layer', callCanvas('groupSelectedLayers'), { ...editableCanvas, disabled: !canvasPaletteState?.canGroupLayers });
    add('toggleLayerVisibility', 'layer', callCanvas('toggleLayerVisibility'), {
      ...managedLayer, disabled: !canvasPaletteState?.canToggleLayerVisibility,
    });
    add('toggleLayerLock', 'layer', callCanvas('toggleLayerLock'), {
      ...managedLayer, disabled: !canvasPaletteState?.canToggleLayerLock,
    });
    add('invertSelection', 'selection', callCanvas('invertSelection'), canvasReady);
    add('deselect', 'selection', callCanvas('deselect'), selection);
    add('copyMerged', 'selection', callCanvas('copyMerged'), { ...canvasReady, shortcut: 'Ctrl+Shift+C' });
    add('toggleQuickMask', 'selection', callCanvas('toggleQuickMask'), canvasReady);
    add('toggleTimeline', 'view', callCanvas('toggleTimeline'), canvasReady);
    add('toggleColorStudio', 'view', callCanvas('toggleColorStudio'), canvasReady);
    add('toggleRulersGuides', 'view', callCanvas('toggleRulersGuides'), canvasReady);
    add('openChat', 'canvas', () => setIsChatOpen(true), onlineRoom);
    add('toggleRoomTimer', 'canvas', () => setIsRoomTimerOpen((v) => !v), onlineRoom);
    add('toggleRoomPoll', 'canvas', () => setIsRoomPollOpen((v) => !v), onlineRoom);

    const panelVisibility = {
      ...(canvasPaletteState?.isTouchLayout
        ? Object.fromEntries(PANEL_IDS.map((id) => [id, canvasPaletteState.mobilePanel === id]))
        : {}),
      filters: canvasPaletteState?.filterPanelOpen,
      align: canvasPaletteState?.alignPanelOpen,
    };
    return buildCommandPaletteItems({
      t, language, context: paletteContext, coreCommands,
      filters: getAllFilters(),
      onOpenFilter: (id) => commandPaletteBridgeRef.current?.openFilter(id),
      isFilterAvailable: (filter) => {
        if (!canvasPaletteState) return false;
        if (filter.tool === 'liquify') return canvasPaletteState.canLiquify;
        if (filter.tool === 'mesh') return canvasPaletteState.canMeshWarp;
        return canvasPaletteState.canFilterNewLayer
          || (canvasPaletteState.canFilterCurrentLayer && filterFitsLayer(filter, activeLayer?.layerType));
      },
      onCreateAdjustment: (kind) => commandPaletteBridgeRef.current?.createAdjustment(kind),
      dockLayout, customWorkspaces, panelVisibility,
      onApplyWorkspace: (id) => { workspaceActions.apply(id); },
      onResetLayout: dockActions.reset,
      onTogglePanel: (id) => {
        const bridge = commandPaletteBridgeRef.current;
        if (bridge) bridge.togglePanel(id);
        else dockActions.toggle(id);
      },
      isPanelAvailable: (id) => {
        if (id === 'filters') return Boolean(canvasPaletteState?.filterPanelOpen
          || canvasPaletteState?.canFilterCurrentLayer || canvasPaletteState?.canFilterNewLayer);
        if (id === 'align') return Boolean(canvasPaletteState?.alignPanelOpen
          || (canvasPaletteState?.hasActiveLayer && activeLayer?.layerType !== 'adjustment'));
        return true;
      },
      autoActions,
      onPlayAutoAction: canvasPaletteState ? (action) => {
        if (!commandPaletteBridgeRef.current || commandPaletteBridgeRef.current.getState().isBusy) return;
        const requestId = globalThis.crypto?.randomUUID?.() ?? `palette_auto_action_${Date.now()}`;
        window.dispatchEvent(new CustomEvent('atelier:run-auto-action', { detail: { action, requestId } }));
      } : undefined,
      onOpenBatchAutoAction: openBatchAutoAction,
      plugins,
      onRunPluginCommand: canvasPaletteState ? (pluginId, commandId) => void handleRunPluginRef.current(pluginId, commandId) : undefined,
    });
  }, [commandPaletteOpen, canvasPaletteState, paletteContext, t, language, activeLayer?.layerType, wrapAroundEnabled,
    grayscaleView, colorWheelGray, toggleWrapAround, dockLayout, customWorkspaces, autoActions, filterRegistryVersion, plugins, openBatchAutoAction]);

  // Rendered on the mode picker too: closing the window from there waits on this prompt.
  const unsavedCloseModal = Boolean(unsavedClosePrompt) && (
    <Suspense fallback={null}>
      <UnsavedCloseModal
        isOpen={Boolean(unsavedClosePrompt)}
        canvasTitles={unsavedClosePrompt?.titles ?? []}
        saving={Boolean(unsavedClosePrompt?.saving)}
        onCancel={() => {
          const prompt = unsavedClosePrompt;
          if (!prompt || prompt.saving) return;
          setUnsavedClosePrompt(null);
          prompt.resolve('cancel');
        }}
        onDiscardAndClose={() => {
          const prompt = unsavedClosePrompt;
          if (!prompt || prompt.saving) return;
          setUnsavedClosePrompt(null);
          void flushAndPrepareClose()
            .catch((err) => console.warn('[Close] Flush failed:', err))
            .finally(() => prompt.resolve('close'));
        }}
        onSaveAndClose={() => {
          const prompt = unsavedClosePrompt;
          if (!prompt || prompt.saving) return;
          setUnsavedClosePrompt({ ...prompt, saving: true });
          const fromGateway = showGateway;
          void (async () => {
            let saved: boolean;
            if (fromGateway) {
              // The project file can only be written from an open canvas: reopen it, then save.
              const target = pickGatewaySaveTarget(currentCanvas?.id, canvases.map((c) => c.id), isCanvasDirty);
              if (target) {
                if (OfflineSessionStore.isOfflineCanvas(target)) {
                  void handleGatewayResolve('offline', undefined, { canvasId: target, offline: true });
                } else {
                  void handleGatewayResolve(ApiService.getServerUrl(), undefined, { canvasId: target });
                }
                const ready = await waitUntil(() => {
                  const access = projectAccessRef.current;
                  return !showGatewayRef.current && Boolean(access?.ready) && access?.canvasId === target &&
                    !canvasBusyLock.isLocked();
                });
                saved = ready ? await handleSaveLuminaProjectRef.current(false) : false;
              } else {
                saved = true;
              }
            } else {
              saved = currentCanvas && isCanvasDirty(currentCanvas.id)
                ? await handleSaveLuminaProject(false)
                : true;
            }
            if (!saved) {
              setUnsavedClosePrompt(null);
              prompt.resolve('cancel');
              return;
            }
            await flushAndPrepareClose().catch((err) => console.warn('[Close] Flush failed:', err));
            setUnsavedClosePrompt(null);
            prompt.resolve('close');
          })();
        }}
      />
    </Suspense>
  );

  const crashRecoveryModal = crashRecovery && (
    <Suspense fallback={null}>
      <CrashRecoveryModal
        canvases={crashRecovery.canvases}
        onClose={closeCrashRecovery}
        onOpen={(id) => {
          closeCrashRecovery();
          if (showGateway || activeCanvasId !== id) void handleGatewayResolve('offline', undefined, { canvasId: id, offline: true });
        }}
        onDuplicate={async (c) => {
          const { canvas: copy, idMap } = await OfflineSessionStore.duplicateCanvas(c.id, `${c.title}${t.crashRecovery.copySuffix}`);
          await canvasPinRefStore.copyCanvas(c.id, copy.id);
          await savedSelections.copyCanvas(c.id, copy.id).catch((error) => console.warn('[Selections] Not copied:', error));
          await canvasSnapshotStore.copyCanvas(c.id, copy.id, idMap).catch((error) => console.warn('[Snapshots] Not copied:', error));
          if (c.thumbnail) handleCanvasThumbnail(copy.id, c.thumbnail);
          if (OfflineSessionStore.isOfflineMode()) setCanvases((prev) => [...prev, copy]);
        }}
      />
    </Suspense>
  );

  // If gateway is active, render ConnectionGateway first.
  if (showGateway) {
    return (
      <>
        <OnboardingTourOverlay />
        {!enteredWithInvite && !isSettingsModalOpen && !isAuthModalOpen && (
          <button type="button" className="fixed bottom-3 left-3 z-[61] rounded-xl border border-indigo-400/40 bg-slate-900 px-3 py-2 text-xs text-indigo-100"
            onClick={() => { setSettingsTab('onboarding'); setIsSettingsModalOpen(true); }}>
            {t.settings.tabOnboarding}
          </button>
        )}
        {isSettingsModalOpen && <Suspense fallback={null}>
          <SettingsModal isOpen initialTab={settingsTab} onClose={() => setIsSettingsModalOpen(false)} />
        </Suspense>}
        <P2PRoomStatusBanner
        p2pRoom={p2pRoom}
        onSaveLumina={() => void handleSaveLuminaProject(true)}
        onLeaveRoom={() => void p2pStarSession.leaveRoom()}
        onDismissHostLeft={() => p2pStarSession.dismissHostLeftBanner()}
        onOpenP2PModal={() => setIsServerModalOpen(true)}
        onUseInviteCode={handleUseInviteCode}
        onOpenTurnSettings={() => {
          setSettingsTab('server');
          setIsSettingsModalOpen(true);
        }}
      />

      <UpdateNoticeBanner />

      <CanvasBusyOverlay />
        <input
          ref={luminaInputRef}
          type="file"
          accept={pickable('.lumina,.luminaproj,.psd,.kra,.clip,.svg,.ora,.procreate,.zip')}
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void handleLoadLuminaData(file);
          }}
        />
        <Suspense fallback={null}>
          <ConnectionGateway
            initialPublicLobby={returnToLobby}
            thumbnails={canvasThumbs}
            onOfflineCanvasChange={handleOfflineGalleryChange}
            focusOnOpen={returningToGateway.current}
            onResolve={handleGatewayResolve}
            initialServerUrl={ApiService.getServerUrl()}
            onOpenLuminaProject={handleOpenLuminaProject}
            onOpenAuth={(serverUrl) => {
              reconnectServer(serverUrl);
              setIsAuthModalOpen(true);
            }}
          />
        </Suspense>
        {isAuthModalOpen && (
          <Suspense fallback={null}>
            <AuthModal
              isOpen={isAuthModalOpen}
              onClose={() => setIsAuthModalOpen(false)}
            />
          </Suspense>
        )}
        {crashRecoveryModal}
        {unsavedCloseModal}
      </>
    );
  }

  const canvasTabs = (
    <CanvasTabsBar
      key="canvas-tabs"
      canvases={canvases}
      activeCanvasId={activeCanvasId}
      thumbnails={canvasThumbs}
      expanded={tabsExpanded}
      placement={tabsPlacement}
      onMove={moveCanvasTabs}
      onToggleExpanded={toggleTabsExpanded}
      onSelectCanvas={(id) => joinCanvas(id)}
      onOpenCreateModal={() => setIsCreateModalOpen(true)}
      onRenameCanvas={handleRenameCanvas}
      onRequestDeleteCanvas={(canvas) => setCanvasToDelete(canvas)}
      onOpenRoomAccess={OfflineSessionStore.isOfflineMode() ? undefined : (canvas) => setCanvasForAccessModal(canvas)}
      isOfflineMode={OfflineSessionStore.isOfflineMode()}
      onCloseCanvas={(canvas) => {
        if (OfflineSessionStore.isOfflineMode()) void handleCloseOfflineCanvas(canvas);
        else handleCloseOnlineCanvas(canvas);
      }}
    />
  );

  return (
    <div
      className="atelier-app flex h-screen h-dvh w-screen flex-col overflow-hidden font-sans"
      style={{
        paddingTop: 'env(safe-area-inset-top, 0px)',
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
        paddingLeft: 'env(safe-area-inset-left, 0px)',
        paddingRight: 'env(safe-area-inset-right, 0px)',
      }}
    >
      <input
        ref={luminaInputRef}
        type="file"
        accept={pickable('.lumina,.luminaproj,.psd,.kra,.clip,.svg,.ora,.procreate,.zip')}
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void handleLoadLuminaData(file);
        }}
      />
      {projectStatusMsg && (
        <div
          role="status"
          className="fixed bottom-12 left-1/2 z-[90] -translate-x-1/2 rounded-xl border border-cyan-500/40 bg-neutral-900/95 px-4 py-2 text-xs font-semibold text-cyan-200 shadow-2xl"
        >
          {projectStatusMsg}
        </div>
      )}
      {(v3Activity.activeBridgeRuns > 0 || v3Activity.mcpServerRunning) && (
        <div
          role="status"
          data-plugin-v3-active-banner="true"
          className="atelier-plugin-sweep fixed bottom-28 left-1/2 z-[91] flex max-w-[calc(100vw-24px)] -translate-x-1/2 items-center gap-2.5 rounded-xl border border-amber-500/50 bg-neutral-900/95 px-3 py-1.5 text-xs text-amber-100 shadow-2xl"
        >
          <span className="truncate font-medium">
            {getPluginLabels(language).v3ActiveBanner}
            {v3Activity.mcpServerRunning ? ' · MCP' : ''}
            {v3Activity.activeBridgeRuns > 0 ? ` (${v3Activity.activeBridgeRuns})` : ''}
          </span>
          <button
            type="button"
            data-plugin-v3-banner-kill="true"
            onClick={() => {
              void killAllPluginV3Bridges().then(() => showProjectToast(getPluginLabels(language).v3KillAllDone));
            }}
            className="atelier-btn !h-6 shrink-0 border-rose-500/50 bg-rose-600/25 !px-2 text-[11px] text-rose-200 hover:bg-rose-600/40"
          >
            {getPluginLabels(language).v3KillAll}
          </button>
        </div>
      )}
      {slowPluginCommand && (
        <div
          role="status"
          className="atelier-plugin-sweep fixed bottom-20 left-1/2 z-[91] flex -translate-x-1/2 items-center gap-3 rounded-xl border border-cyan-500/50 bg-neutral-900/95 px-3.5 py-2 text-xs text-cyan-100 shadow-2xl"
        >
          <span className="truncate font-medium">
            {slowPluginCommand} · {getPluginLabels(language).working}
          </span>
          <button
            type="button"
            onClick={() => pluginCmdAbortRef.current?.abort()}
            className="atelier-btn !h-6 border-rose-500/50 bg-rose-600/25 !px-2 text-[11px] text-rose-200 hover:bg-rose-600/40"
          >
            {getPluginLabels(language).abort}
          </button>
        </div>
      )}
      {currentCanvas && <MemoryNotice onSave={() => void handleSaveLuminaProject(false)} />}
      {showTopMenuBar && (
        <TopNavbar
          currentCanvas={currentCanvas}
          wrapAroundEnabled={wrapAroundEnabled}
          onToggleWrapAround={currentCanvas && !roomLocked ? toggleWrapAround : undefined}
          onCreateAdjustmentLayer={canCreateAdjustmentLayer ? (kind: AdjustmentKind) => {
            window.dispatchEvent(new CustomEvent('atelier:create-adjustment-layer', { detail: { kind } }));
          } : undefined}
          plugins={plugins}
          openPluginPanels={openPluginPanels}
          activePluginToolKey={activePluginToolKey}
          onManagePlugins={() => setIsPluginManagerOpen(true)}
          onRunPlugin={(pluginId, commandId) => void handleRunPlugin(pluginId, commandId)}
          onTogglePluginPanel={handleTogglePluginPanel}
          onSelectPluginTool={handleSelectPluginTool}
          onOpenCreateCanvas={() => setIsCreateModalOpen(true)}
          onOpenProject={handleOpenLuminaProject}
          onOpenBatchMigrate={() => setBatchMigrateOpen(true)}
          onSaveProject={() => void handleSaveLuminaProject(false)}
          onSaveProjectAs={() => void handleSaveLuminaProject(true)}
          onSaveIncremental={() => void handleSaveIncremental()}
          onStartPages={hasSoloFolders ? undefined : dispatchStartPages}
          onPackShotProject={(window as any).atelierDesktop?.writeShotFolder && currentCanvasHasShots ? () => void handleSaveLuminaProject(true, { packedCopy: true }) : undefined}
          onShowStorage={() => void readStorageInfo()}
          onOpenAuth={() => setIsAuthModalOpen(true)}
          onOpenProfile={() => setIsProfileModalOpen(true)}
          onOpenReplay={() => setIsReplayModalOpen(true)}
          onOpenExport={() => setIsExportModalOpen(true)}
          onOpenCapsule={() => setIsCapsuleModalOpen(true)}
          onOpenServer={() => setIsServerModalOpen(true)}
          onOpenGateway={openGateway}
          onOpenSettings={(tab?: string) => { setSettingsTab(tab); setIsSettingsModalOpen(true); }}
          onOpenCommandPalette={openCommandPalette}
          onOpenHelp={(query) => { setHelpQuery(query ?? ''); setIsHelpOpen(true); }}
          onOpenAdmin={OfflineSessionStore.isOfflineMode() ? undefined : () => setIsAdminDashboardOpen(true)}
          onToggleTimer={() => setIsRoomTimerOpen((v) => !v)}
          isTimerOpen={isRoomTimerOpen}
          hasActiveTimer={Boolean(roomTimer && (roomTimer.status === 'running' || roomTimer.status === 'paused'))}
          onTogglePoll={() => setIsRoomPollOpen((v) => !v)}
          isPollOpen={isRoomPollOpen}
          hasOpenPoll={Boolean(roomPoll && roomPoll.status === 'open')}
          onOpenChat={() => setIsChatOpen(true)}
          hasUnreadChat={!isChatOpen && latestIncomingChatId !== null && latestIncomingChatId !== lastReadChatId}
          onOpenResize={() => setResizeRequest((n) => n + 1)}
          onImportImages={(files) => {
            if (canvasBusyLock.isLocked()) return;
            setImportImagesRequest((prev) => ({ files, id: (prev?.id ?? 0) + 1 }));
          }}
        />
      )}

      {showCanvasTabs && tabsPlacement === 'top' && canvasTabs}
      <div key="canvas-workspace" data-canvas-workspace="" className="relative flex min-h-0 flex-1 overflow-hidden">
        {roomLocked ? (
          <div className="atelier-workspace flex flex-1 items-center justify-center">
            <div className="flex flex-col items-center gap-3 text-sm text-neutral-400">
              <span className="text-4xl" aria-hidden>🔒</span>
              <span>
                {checkingMembership
                  ? '正在確認房間權限…'
                  : gateMode === 'whitelist' ? t.canvas.roomWhitelistRequired
                  : gateMode === 'password' ? t.canvas.roomPasswordRequired
                  : t.publicLobby.title}
              </span>
              {!checkingMembership && gateMode === 'password' && promptHiddenFor === currentCanvas?.id && (
                <button type="button" onClick={() => setPromptHiddenFor(null)}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500">
                  輸入房間密碼
                </button>
              )}
            </div>
          </div>
        ) : (
          <Suspense fallback={<div className="flex flex-1 items-center justify-center text-sm text-neutral-400">載入畫布中…</div>}>
            <CanvasWorkspace
              animatedFileId={animatedFileId}
              onTimelineShown={() => setAnimatedFileId(null)}
              clipVideos={clipVideos}
              onClipVideosDone={() => setClipVideos(null)}
              folderAccess={folderAccess}
              canvas={currentCanvas}
              onUpdateCanvasBgColor={currentCanvas ? (bgColor) => handleUpdateCanvasBgColor(currentCanvas.id, bgColor) : undefined}
              wrapAroundEnabled={wrapAroundEnabled}
              onToggleWrapAround={toggleWrapAround}
              activeLayer={activeLayer}
              layers={layers}
              layersLoaded={settledLayerListId === currentCanvas?.id}
              onCanvasResized={handleCanvasResized}
              onOpenSettings={(tab?: string) => { setSettingsTab(tab); setIsSettingsModalOpen(true); }}
              hasInviteLink={enteredWithInvite || p2pRoom.active || Boolean(sharedRoomFromLocation())}
              onboardingModalOpen={isSettingsModalOpen || isServerModalOpen || isCreateModalOpen || isReplayModalOpen ||
                isExportModalOpen || isAuthModalOpen || isAutoSaveRestoreOpen || isHelpOpen || commandPaletteOpen}
              onCanvasThumbnail={handleCanvasThumbnail}
              onCanvasDirty={markCanvasDirty}
              resizeRequest={resizeRequest}
              importImagesRequest={importImagesRequest}
              onRequestCreateMyLayer={() => setIsCreateMyLayerModalOpen(true)}
              onSelectLayer={(id) => setActiveLayerId(id)}
              onCreateLayer={handleCreateLayer}
              onToggleLock={handleToggleLock}
              onToggleVisibility={handleToggleVisibility}
              onDeleteLayer={handleDeleteLayer}
              onReleaseLayer={handleReleaseLayer}
              onClaimLayer={handleClaimLayer}
              onReorderLayer={handleReorderLayer}
              onUpdateLayerProps={handleUpdateLayerProps}
              onTransferLayer={handleTransferLayer}
              roomMembers={members}
              onOpenChat={() => setIsChatOpen(true)}
              onOpenAuth={() => setIsAuthModalOpen(true)}
              onQuickEnterCanvas={async () => {
                if (canvases.length > 0) {
                  joinCanvas(canvases[0].id);
                  return;
                }
                try {
                  const list = await ApiService.listCanvases();
                  if (list.length > 0) {
                    setCanvases(list);
                    joinCanvas(list[0].id);
                  } else if (isGuest) {
                    setIsAuthModalOpen(true);
                  } else {
                    const res = await ApiService.createCanvas({
                      title: '🎨 流光畫室 1',
                      width: 2048,
                      height: 2048,
                    });
                    setCanvases([res.canvas]);
                    joinCanvas(res.canvas.id);
                  }
                } catch (err: any) {
                  console.error('Quick enter error:', err);
                  setIsCreateModalOpen(true);
                }
              }}
              onQuickCreateCanvas={() => setIsCreateModalOpen(true)}
              onRegisterGetLayerCanvases={registerProjectAccess}
              onRegisterPluginAccess={registerPluginAccess}
              onRegisterCommandPaletteBridge={registerCommandPaletteBridge}
              onActivePluginToolChange={setActivePluginToolKey}
              onRegisterBakeScreentone={(fn) => {
                bakeScreentoneRef.current = fn;
              }}
              onRegisterRecordLayerCreation={registerRecordLayerCreation}
            />
            </Suspense>
        )}
      </div>

      {showCanvasTabs && tabsPlacement === 'bottom' && canvasTabs}

      {currentCanvas && roomLocked && !checkingMembership && promptHiddenFor !== currentCanvas.id && (
        <Suspense fallback={null}>
          <RoomPasswordModal
            key={currentCanvas.id + gateMode}
            canvasTitle={currentCanvas.title}
            gateMode={gateMode}
            isWhitelistOnly={isWhitelistLocked}
            error={serverRefused && (roomAccessError?.code === 'PASSWORD_INVALID' || roomAccessError?.code === 'WHITELIST_REQUIRED') ? roomAccessError.message : null}
            isGuest={isGuest}
            onSubmit={handleUnlockRoom}
            onChooseAnother={() => {
              if (gateMode !== 'password' && gateMode !== 'whitelist') {
                setReturnToLobby(true);
                clearActiveCanvas();
                setShowGateway(true);
                return;
              }
              setPromptHiddenFor(currentCanvas.id);
              if (!tabsExpanded) toggleTabsExpanded();
            }}
            onLogin={() => setIsAuthModalOpen(true)}
          />
        </Suspense>
      )}

      {canvasForAccessModal && (
        <Suspense fallback={null}>
          <RoomAccessModal
            canvas={canvasForAccessModal}
            onClose={() => setCanvasForAccessModal(null)}
            onUpdated={(updated) => {
              setCanvases((prev) => prev.map((c) => (c.id === updated.id ? { ...c, ...updated } : c)));
            }}
          />
        </Suspense>
      )}

      {isAuthModalOpen && (
        <Suspense fallback={null}>
          <AuthModal
            isOpen={isAuthModalOpen}
            onClose={() => setIsAuthModalOpen(false)}
          />
        </Suspense>
      )}

      {isCreateModalOpen && (
        <Suspense fallback={null}>
          <CreateCanvasModal
            isOpen={isCreateModalOpen}
            groups={OfflineSessionStore.isOfflineMode() ? undefined : canvases.flatMap((canvas) => canvas.group && canvas.group.ownerId === user?.id ? [canvas.group] : [])}
            initialGroupId={currentCanvas?.group?.ownerId === user?.id ? currentCanvas?.group?.id : undefined}
            defaultTitle={getNextCanvasTitle(currentCanvas?.title || (canvases.length > 0 ? canvases[canvases.length - 1].title : '畫布 1'))}
            onClose={() => setIsCreateModalOpen(false)}
            onCreate={handleCreateCanvas}
          />
        </Suspense>
      )}

      {storageInfo && currentCanvas && (
        <AtelierModal title={t.navbar.projectStorage} width="md" onClose={() => setStorageInfo(null)}>
          <dl className="space-y-4">
            <div>
              <dt className="font-semibold text-neutral-200">{t.navbar.autosaveLocation}</dt>
              <dd className="mt-1 text-neutral-300">
                {OfflineSessionStore.isOfflineCanvas(currentCanvas.id) ? t.navbar.offlineAutosave : t.navbar.serverAutosave}
              </dd>
              <dd className="mt-1 break-all font-mono text-indigo-200 select-text">
                {OfflineSessionStore.isOfflineCanvas(currentCanvas.id) ? storageInfo.desktopFolder : ApiService.getServerOrigin()}
              </dd>
            </div>
            <div>
              <dt className="font-semibold text-neutral-200">{t.navbar.projectFileLocation}</dt>
              <dd className="mt-1 break-all text-neutral-300 select-text">
                {OfflineSessionStore.getCanvasFilePath(currentCanvas.id) || t.navbar.projectFileNotChosen}
              </dd>
              {!ApiService.isDesktopEnv() && <dd className="mt-1 text-neutral-400">{t.navbar.browserSaveLocation}</dd>}
            </div>
            {storageInfo.autosaveDir && (
              <div>
                <dt className="font-semibold text-neutral-200">{t.settings.autosaveDirLabel}</dt>
                <dd className="mt-1 break-all font-mono text-indigo-200 select-text">{storageInfo.autosaveDir}</dd>
              </div>
            )}
          </dl>
        </AtelierModal>
      )}

      {crashRecoveryModal}
      {unsavedCloseModal}

      {Boolean(canvasToDelete) && (
        <Suspense fallback={null}>
          <DeleteCanvasConfirmModal
            isOpen={Boolean(canvasToDelete)}
            canvas={canvasToDelete}
            onClose={() => setCanvasToDelete(null)}
            onConfirm={handleDeleteCanvas}
          />
        </Suspense>
      )}

      <OverlayPresence open={isReplayModalOpen}>
        <Suspense fallback={null}>
          <TimeLapseModal
            isOpen
            onClose={() => setIsReplayModalOpen(false)}
            canvas={currentCanvas}
            layers={layers}
            seedParticipants={replaySeedParticipants}
          />
            </Suspense>
      </OverlayPresence>

      {batchMigrateOpen && (
        <Suspense fallback={null}>
          <BatchMigrateModal open={batchMigrateOpen} onClose={() => setBatchMigrateOpen(false)} />
        </Suspense>
      )}

      {batchAutoActionState.open && (
        <Suspense fallback={null}>
          <BatchAutoActionModal
            open={batchAutoActionState.open}
            onClose={() => setBatchAutoActionState({ open: false })}
            initialActionId={batchAutoActionState.actionId}
            initialMode={batchAutoActionState.mode}
            hasCanvas={paletteHasCanvas && currentCanvas?.id === batchAutoActionState.canvasId}
            readOnly={paletteContext.isReadOnly}
            layerTargets={batchAutoActionState.selection?.targets}
            selectedLayerIds={batchAutoActionState.selection?.selectedIds}
            onRunLayerBatch={batchAutoActionState.selection && commandPaletteBridgeRef.current ? (params) => {
              const bridge = commandPaletteBridgeRef.current;
              if (!bridge || canvasIdRef.current !== batchAutoActionState.canvasId) {
                return Promise.reject(new Error(t.batchAutoAction.errors.noLayers));
              }
              return bridge.runBatchLayers(params);
            } : undefined}
          />
        </Suspense>
      )}

      {isExportModalOpen && (
        <Suspense fallback={null}>
          <ExportModal
            isOpen={isExportModalOpen}
            onClose={() => setIsExportModalOpen(false)}
            canvas={currentCanvas}
            layers={layers}
            activeLayerId={activeLayerId}
            fastAccess={projectAccessRef.current}
            getLayerCanvases={handleGetLayerCanvases}
            openCanvases={canvases}
            readCanvasForBatch={handleReadCanvasForBatch}
          />
            </Suspense>
      )}

      {isServerModalOpen && (
        <Suspense fallback={null}>
          <ServerModal
            isOpen={isServerModalOpen}
            onClose={() => setIsServerModalOpen(false)}
            onOpenGateway={openGateway}
            onOpenTurnSettings={() => {
              setIsServerModalOpen(false);
              setSettingsTab('server');
              setIsSettingsModalOpen(true);
            }}
            canvasId={currentCanvas?.id}
          />
            </Suspense>
      )}

      <OverlayPresence open={isHelpOpen}>
        <Suspense fallback={null}>
          <HelpCenter onClose={() => { setIsHelpOpen(false); setHelpQuery(''); }} initialQuery={helpQuery}
            onOpenShortcutSettings={() => { setIsHelpOpen(false); setSettingsTab('shortcuts'); setIsSettingsModalOpen(true); }} />
        </Suspense>
      </OverlayPresence>

      <OverlayPresence open={isPluginManagerOpen}>
        <Suspense fallback={null}>
          <PluginManager
            plugins={plugins}
            isCollaborativeRoom={Boolean(currentCanvas?.id && !OfflineSessionStore.isOfflineCanvas(currentCanvas.id))}
            onOpenV3Console={() => {
              setIsPluginManagerOpen(false);
              setIsPluginV3ConsoleOpen(true);
            }}
            onClose={() => setIsPluginManagerOpen(false)}
          />
        </Suspense>
      </OverlayPresence>

      <OverlayPresence open={isPluginV3ConsoleOpen}>
        <Suspense fallback={null}>
          <PluginV3BridgeModal
            isCollaborativeRoom={Boolean(currentCanvas?.id && !OfflineSessionStore.isOfflineCanvas(currentCanvas.id))}
            onNotice={(msg) => showProjectToast(msg)}
            onClose={() => setIsPluginV3ConsoleOpen(false)}
          />
        </Suspense>
      </OverlayPresence>

      <OverlayPresence open={v3ConsentQueue.length > 0}>
        <Suspense fallback={null}>
          {v3ConsentQueue[0] && (
            <PluginV3ConsentModal
              request={v3ConsentQueue[0].request}
              onResolve={(decision) => {
                const current = v3ConsentQueue[0];
                setV3ConsentQueue((prev) => prev.slice(1));
                current?.resolve(decision);
              }}
            />
          )}
        </Suspense>
      </OverlayPresence>

      {currentCanvas && !roomLocked && (() => {
        const currentMemberRaw = members.find((m) => m.userId === user?.id);
        const roleRaw = currentMemberRaw
          ? ('canvasRole' in currentMemberRaw && currentMemberRaw.canvasRole
              ? currentMemberRaw.canvasRole
              : 'role' in currentMemberRaw
                ? currentMemberRaw.role
                : undefined)
          : undefined;
        const validRole: CanvasMemberModel['role'] | undefined =
          roleRaw === 'owner' || roleRaw === 'admin' || roleRaw === 'editor' || roleRaw === 'viewer'
            ? roleRaw
            : undefined;
        const currentCanvasMember: CanvasMemberModel | null = validRole && user
          ? {
              canvasId: currentCanvas.id,
              userId: user.id,
              role: validRole,
              ...getCanvasRoleCapabilities(validRole),
              joinedAt: 0,
            }
          : null;
        const panelEntries = plugins.flatMap(({ manifest, enabled }) => {
          if (!enabled || !isModernPluginManifest(manifest) || !manifest.permissions.includes('ui:panel')) return [];
          return manifest.panels.map((panel) => ({
            key: `${manifest.id}:${panel.id}`,
            plugin: manifest,
            panel,
          }));
        });
        return panelEntries.map(({ key, plugin, panel }) => {
          const openIdx = openPluginPanels.indexOf(key);
          const isOpen = openIdx !== -1;
          return (
            <OverlayPresence key={key} open={isOpen}>
              <Suspense fallback={null}>
                <PluginPanelWindow
                  plugin={plugin}
                  panel={panel}
                  layers={layers}
                  activeLayerId={activeLayerId}
                  user={user}
                  isGuest={isGuest}
                  canvasMember={currentCanvasMember}
                  stackIndex={Math.max(0, openIdx)}
                  onExecute={(actionId, vals, opts) => handlePluginPanelAction(plugin, panel.id, actionId, vals, opts)}
                  onNotice={showProjectToast}
                  onClose={() => setOpenPluginPanels((prev) => prev.filter((k) => k !== key))}
                />
              </Suspense>
            </OverlayPresence>
          );
        });
      })()}
      {(!currentCanvas || roomLocked) && <OnboardingTourOverlay />}
      <OverlayPresence open={isSettingsModalOpen}>
        <Suspense fallback={null}>
          <SettingsModal
            isOpen
            initialTab={settingsTab}
            onClose={() => setIsSettingsModalOpen(false)}
          />
            </Suspense>
      </OverlayPresence>
      <OverlayPresence open={isAutoSaveRestoreOpen}>
        <Suspense fallback={null}>
          <AutoSaveRestoreModal
            onClose={() => setIsAutoSaveRestoreOpen(false)}
            onRestore={(data, fileName) => loadLuminaRef.current(new File([data as BlobPart], fileName.replace(/[.]autosave(-[0-9-]+)?[.]lumina$/i, '.lumina').replace(/[.]autosave-project$/i, '.luminaproj')))}
          />
        </Suspense>
      </OverlayPresence>

      <OverlayPresence open={isProfileModalOpen}>
        <Suspense fallback={null}>
          <UserProfileModal
            isOpen
            onClose={() => setIsProfileModalOpen(false)}
          />
            </Suspense>
      </OverlayPresence>

      {isCreateMyLayerModalOpen && (
        <Suspense fallback={null}>
          <CreateMyLayerModal
            isOpen={isCreateMyLayerModalOpen}
            onClose={() => setIsCreateMyLayerModalOpen(false)}
            onCreateLayer={async (name, blendMode, layerType) => {
              const created = await handleCreateLayer(name, blendMode, layerType, undefined, undefined, { autoClip: true });
              if (created) recordLayerCreationRef.current?.(created);
              return created;
            }}
          />
        </Suspense>
      )}

      <OverlayPresence open={isCapsuleModalOpen}>
        <Suspense fallback={null}>
          <TimeCapsuleModal
            isOpen
            onClose={() => setIsCapsuleModalOpen(false)}
            canvas={currentCanvas}
            layers={layers}
            getLayerCanvases={projectAccessRef.current?.readLayers ?? null}
            onRestoreCanvas={async (content, onProgress, preserveAuthors) => {
              if (isGuest) throw new Error('請先登入帳號：還原會建立一張新畫布。');
              const { TimeCapsuleEngine } = await import('./engine/TimeCapsuleEngine');
              const restored = await TimeCapsuleEngine.restoreToNewCanvas(content, onProgress, preserveAuthors);
              setCanvases((prev) => [...prev.filter((c) => c.id !== restored.id), restored]);
              joinCanvas(restored.id);
            }}
          />
            </Suspense>
      </OverlayPresence>

      {commandPaletteOpen && (
        <Suspense fallback={null}>
          <CommandPaletteModal
            open={commandPaletteOpen}
            onClose={closeCommandPalette}
            items={commandPaletteItems}
            context={paletteContext}
            mruIds={mruIds}
            onRecordMru={commandPaletteMruStore.record}
          />
        </Suspense>
      )}

      {(hasOpenedChat || isChatOpen) && (
        <Suspense fallback={null}>
          <LiveChatDrawer
            isOpen={isChatOpen}
            onClose={() => setIsChatOpen(false)}
            onOpenPoll={() => setIsRoomPollOpen(true)}
            canAddCanvasSticker={Boolean(
              currentCanvas &&
              !OfflineSessionStore.isOfflineCanvas(currentCanvas.id) &&
              !isGuest &&
              !isCanvasViewerForUser({ user, isGuest, members, canvasOwnerId: currentCanvas.ownerId ?? null })
            )}
            onImportAttachment={
              !currentCanvas || (!OfflineSessionStore.isOfflineCanvas(currentCanvas.id) &&
                isCanvasViewerForUser({ user, isGuest, members, canvasOwnerId: currentCanvas.ownerId ?? null }))
                ? undefined
                : (file) => {
                    if (canvasBusyLock.isLocked()) return;
                    setImportImagesRequest((prev) => ({ files: [file], id: (prev?.id ?? 0) + 1 }));
                  }
            }
          />
        </Suspense>
      )}

      {!showGateway && currentCanvas && !roomLocked && (isRoomTimerOpen || roomTimer) && (
        <Suspense fallback={null}>
          <RoomFloatingTimer
            isOpen={isRoomTimerOpen}
            onClose={() => setIsRoomTimerOpen(false)}
            actorRole={roomCollabActorRole}
            isOfflineCanvas={OfflineSessionStore.isOfflineCanvas(currentCanvas.id)}
            renderCanvasPreview={() => projectAccessRef.current?.renderPreviewDataUrl(2048) ?? Promise.resolve(null)}
            painterNames={p2pRoom.active ? p2pRoom.members.map((m) => m.displayName) : members.map((m) => m.displayName)}
          />
        </Suspense>
      )}

      {!showGateway && currentCanvas && !roomLocked && isRoomPollOpen && (
        <Suspense fallback={null}>
          <RoomPollPanel
            isOpen={isRoomPollOpen}
            onClose={() => setIsRoomPollOpen(false)}
            actorRole={roomCollabActorRole}
            isOfflineCanvas={OfflineSessionStore.isOfflineCanvas(currentCanvas.id)}
          />
        </Suspense>
      )}

      {isAdminDashboardOpen && (
        <Suspense fallback={null}>
          <AdminDashboardModal
            isOpen={isAdminDashboardOpen}
            onClose={() => setIsAdminDashboardOpen(false)}
          />
            </Suspense>
      )}

      <P2PRoomStatusBanner
        p2pRoom={p2pRoom}
        onSaveLumina={() => void handleSaveLuminaProject(true)}
        onLeaveRoom={() => void p2pStarSession.leaveRoom()}
        onDismissHostLeft={() => p2pStarSession.dismissHostLeftBanner()}
        onOpenP2PModal={() => setIsServerModalOpen(true)}
        onUseInviteCode={handleUseInviteCode}
        onOpenTurnSettings={() => {
          setSettingsTab('server');
          setIsSettingsModalOpen(true);
        }}
      />

      <UpdateNoticeBanner />

      <CanvasBusyOverlay />
    </div>
  );
};
