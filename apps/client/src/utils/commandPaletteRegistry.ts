import { ADJUSTMENT_KINDS, type AdjustmentKind } from '@atelier/shared';
import {
  BUILTIN_WORKSPACE_IDS,
  PANEL_IDS,
  type CustomWorkspacePreset,
  type DockLayoutState,
  type PanelId,
} from '../components/workspace/dockStore';
import type { AutoAction } from '../engine/ActionRecorder';
import { getLoadedTranslations, type CommandPaletteCoreCommandId, type Language, type Translations } from '../locales';
import { resolvePluginName, resolvePluginText, type PluginCommandV2 } from '../plugins/pluginApi';
import type { InstalledPlugin } from '../plugins/pluginStore';
import { filterLabel, getAllFilters, type FilterDef, type FilterItemKey } from './filterRegistry';

export const COMMAND_PALETTE_CATEGORIES = [
  'canvas', 'file', 'layer', 'selection', 'view', 'filter',
  'adjustment', 'workspace', 'panel', 'autoAction', 'plugin',
] as const;

export type CommandPaletteCategory = typeof COMMAND_PALETTE_CATEGORIES[number];

export interface CommandPaletteContext {
  hasCanvas: boolean;
  isOffline: boolean;
  isReadOnly: boolean;
  isBusy: boolean;
  hasActiveLayer: boolean;
  canEditActiveLayer: boolean;
  canManageLayers: boolean;
  hasSelection: boolean;
}

export interface CommandPaletteItem {
  id: string;
  category: CommandPaletteCategory;
  label: string;
  description?: string;
  categoryLabel: string;
  aliases?: readonly string[];
  shortcut?: string;
  requiresCanvas?: boolean;
  requiresEditable?: boolean;
  requiresActiveLayer?: boolean;
  requiresEditableLayer?: boolean;
  requiresManageLayer?: boolean;
  requiresSelection?: boolean;
  offlineOnly?: boolean;
  onlineOnly?: boolean;
  disabled?: boolean;
  active?: boolean;
  run: () => void | Promise<void>;
}

export interface CommandPaletteStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface KeyboardTarget {
  tagName?: string;
  isContentEditable?: boolean;
  contentEditable?: string;
  parentElement?: unknown;
  parentNode?: unknown;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
}

const EDITABLE_SELECTOR = '[contenteditable="true"], [contenteditable=""]';

export function isEditableKeyboardTarget(target: unknown): boolean {
  if (typeof target !== 'object' || target === null) return false;

  const checked = new Set<object>();
  let node: unknown = target;
  while (typeof node === 'object' && node !== null && !checked.has(node)) {
    checked.add(node);
    const element = node as KeyboardTarget;
    const tag = typeof element.tagName === 'string' ? element.tagName.toLowerCase() : undefined;
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || element.isContentEditable) return true;

    const rawAttribute = typeof element.getAttribute === 'function'
      ? element.getAttribute('contenteditable')
      : element.contentEditable;
    const attribute = typeof rawAttribute === 'string' ? rawAttribute.toLowerCase() : undefined;
    if (attribute === '' || attribute === 'true' || attribute === 'plaintext-only') return true;
    if (attribute === 'false') return false;

    node = element.parentElement ?? element.parentNode;
  }
  const element = target as KeyboardTarget;
  return typeof element.closest === 'function' && Boolean(element.closest(EDITABLE_SELECTOR));
}

export function isCommandPaletteShortcut(ev: {
  key?: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}): boolean {
  return Boolean(
    (ev.ctrlKey || ev.metaKey) && !ev.altKey && !ev.shiftKey
    && (ev.key?.toLowerCase() === 'k' || ev.code === 'KeyK'),
  );
}

export function canOpenCommandPalette(opts: { isBusy: boolean; target?: unknown }): boolean {
  return !opts.isBusy && !isEditableKeyboardTarget(opts.target);
}

export const COMMAND_PALETTE_MRU_STORAGE_KEY = 'atelier_command_palette_mru_v1';
export const COMMAND_PALETTE_MRU_LIMIT = 20;

function defaultMruStorage(): CommandPaletteStorage | undefined {
  try {
    return (globalThis as { localStorage?: CommandPaletteStorage }).localStorage;
  } catch {
    return undefined;
  }
}

function readMru(storage: CommandPaletteStorage | null | undefined, limit: number): string[] {
  try {
    const raw = storage?.getItem(COMMAND_PALETTE_MRU_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((id): id is string => typeof id === 'string' && id.trim() !== ''))].slice(0, limit);
  } catch {
    return [];
  }
}

function writeMru(storage: CommandPaletteStorage | null | undefined, ids: readonly string[]): void {
  try {
    storage?.setItem(COMMAND_PALETTE_MRU_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // The in-memory store remains usable when storage is blocked or full.
  }
}

export function loadCommandPaletteMru(storage: CommandPaletteStorage | null | undefined = defaultMruStorage()): string[] {
  return readMru(storage, COMMAND_PALETTE_MRU_LIMIT);
}

export function recordCommandPaletteMru(
  commandId: string,
  storage: CommandPaletteStorage | null | undefined = defaultMruStorage(),
  limit = COMMAND_PALETTE_MRU_LIMIT,
): string[] {
  const max = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : COMMAND_PALETTE_MRU_LIMIT;
  const ids = readMru(storage, max);
  if (!commandId.trim()) return ids;
  const next = [commandId, ...ids.filter((id) => id !== commandId)].slice(0, max);
  writeMru(storage, next);
  return next;
}

export function createCommandPaletteMruStore(storage: CommandPaletteStorage | null | undefined = defaultMruStorage()) {
  let ids: readonly string[] = loadCommandPaletteMru(storage);
  const listeners = new Set<() => void>();

  const update = (next: readonly string[]) => {
    writeMru(storage, next);
    if (next.length === ids.length && next.every((id, index) => id === ids[index])) return ids;
    ids = next;
    listeners.forEach((listener) => listener());
    return ids;
  };

  return {
    getIds: () => ids,
    record: (id: string) => id.trim()
      ? update([id, ...ids.filter((seen) => seen !== id)].slice(0, COMMAND_PALETTE_MRU_LIMIT))
      : ids,
    clear: () => { update([]); },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export function normalizeSearchText(text: string): string {
  return text.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
}

function compactShortcut(text: string): string {
  return text
    .replace(/⌘/gu, 'cmd')
    .replace(/⌥/gu, 'alt')
    .replace(/⇧/gu, 'shift')
    .replace(/⌃/gu, 'ctrl')
    .replace(/\b(?:control|command|option)\b/gu, (modifier) => {
      if (modifier === 'control') return 'ctrl';
      return modifier === 'command' ? 'cmd' : 'alt';
    })
    .replace(/(?:^|[+\s])([+-])$/u, (_match, key: string) => key === '+' ? 'plus' : 'minus')
    .replace(/[\s+\p{Pd}]/gu, '');
}

function matchQuality(field: string, query: string, characters: readonly string[]): number {
  if (field === query) return 5;
  if (field.startsWith(query)) return 4;

  let position = field.indexOf(query);
  const includes = position !== -1;
  while (position !== -1) {
    if (!/[\p{L}\p{N}\p{M}]$/u.test(field.slice(0, position))) return 3;
    position = field.indexOf(query, position + 1);
  }
  if (includes) return 2;

  let next = 0;
  for (const character of field) {
    if (character === characters[next] && ++next === characters.length) return 1;
  }
  return 0;
}

export function scoreCommandMatch(item: CommandPaletteItem, query: string): number {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) return 0;
  const fields = [
    { values: [item.label], weight: 5 },
    { values: item.aliases ?? [], weight: 4 },
    { values: item.shortcut?.split(/\s+\/\s+/u) ?? [], weight: 3 },
    { values: [item.categoryLabel], weight: 2 },
    { values: item.description ? [item.description] : [], weight: 1 },
  ].flatMap(({ values, weight }) => values.map((value) => ({ value: normalizeSearchText(value), weight })));

  const tokens = normalizedQuery.split(' ');
  const compactQuery = compactShortcut(normalizedQuery);
  const exactShortcut = Boolean(compactQuery && fields.some(
    ({ value, weight }) => weight === 3 && compactShortcut(value) === compactQuery,
  ));

  let score = 0;
  for (const token of tokens) {
    const chars = [...token];
    let best = exactShortcut ? 53 : 0;
    for (const { value, weight } of fields) {
      const quality = matchQuality(value, token, chars);
      if (quality) best = Math.max(best, quality * 10 + weight);
    }
    if (!best) return 0;
    score += best;
  }
  if (tokens.length > 1 && fields.some(({ value }) => value === normalizedQuery)) score += 3;
  return score;
}

export function isCommandAvailable(item: CommandPaletteItem, ctx?: Partial<CommandPaletteContext>): boolean {
  return !(
    ctx?.isBusy
    || item.disabled
    || (item.requiresCanvas && !ctx?.hasCanvas)
    || (item.requiresEditable && ctx?.isReadOnly)
    || (item.requiresActiveLayer && !ctx?.hasActiveLayer)
    || (item.requiresEditableLayer && !ctx?.canEditActiveLayer)
    || (item.requiresManageLayer && !ctx?.canManageLayers)
    || (item.requiresSelection && !ctx?.hasSelection)
    || (item.offlineOnly && !ctx?.isOffline)
    || (item.onlineOnly && ctx?.isOffline)
  );
}

export function filterAndRankCommands(
  items: readonly CommandPaletteItem[],
  query: string,
  opts?: {
    mruIds?: readonly string[];
    context?: Partial<CommandPaletteContext>;
    category?: CommandPaletteCategory | 'all';
    includeDisabled?: boolean;
  },
): CommandPaletteItem[] {
  if (opts?.context?.isBusy) return [];

  const searching = Boolean(normalizeSearchText(query));
  const mru = new Map<string, number>();
  opts?.mruIds?.forEach((id, rank) => {
    if (!mru.has(id)) mru.set(id, rank);
  });

  return items.flatMap((item, index) => {
    const available = isCommandAvailable(item, opts?.context);
    if (!available && !opts?.includeDisabled) return [];
    if (opts?.category && opts.category !== 'all' && item.category !== opts.category) return [];
    const rank = (available ? mru.get(item.id) : undefined) ?? Infinity;
    const score = searching ? scoreCommandMatch(item, query) : 0;
    if (searching && !score) return [];
    return [{ item, index, rank, score: score + (searching && rank < Infinity ? 2 : 0) }];
  }).sort((a, b) => b.score - a.score || a.rank - b.rank || a.index - b.index)
    .map(({ item }) => item);
}

export interface CommandPaletteBuildDeps {
  t: Translations;
  language: Language;
  allTranslations?: Partial<Record<Language, Translations>>;
  context: CommandPaletteContext;
  /** Use keys from t.commandPalette.commands, optionally prefixed with the category and a colon. */
  coreCommands: readonly CommandPaletteItem[];
  filters?: readonly FilterDef[];
  onOpenFilter?: (filterId: string) => void;
  isFilterAvailable?: (filter: FilterDef) => boolean;
  onCreateAdjustment?: (kind: AdjustmentKind) => void;
  dockLayout?: DockLayoutState;
  customWorkspaces?: readonly CustomWorkspacePreset[];
  onApplyWorkspace?: (id: string) => void;
  onResetLayout?: () => void;
  onTogglePanel?: (panelId: PanelId) => void;
  panelVisibility?: Partial<Record<PanelId, boolean>>;
  isPanelAvailable?: (panelId: PanelId) => boolean;
  autoActions?: readonly AutoAction[];
  onPlayAutoAction?: (action: AutoAction) => void;
  onOpenBatchAutoAction?: () => void;
  plugins?: readonly InstalledPlugin[];
  onRunPluginCommand?: (pluginId: string, commandId: string) => void;
}

const SEARCH_LANGUAGES = ['zh-TW', 'zh-CN', 'en-US', 'ja-JP'] as const;
const PALETTE_PANEL_IDS: readonly PanelId[] = [...PANEL_IDS, 'filters', 'align', 'celStudio'];

export function buildCommandPaletteItems(deps: CommandPaletteBuildDeps): CommandPaletteItem[] {
  const {
    t, language, allTranslations, context, coreCommands, filters = getAllFilters(),
    onOpenFilter, isFilterAvailable, onCreateAdjustment, dockLayout, customWorkspaces = [],
    onApplyWorkspace, onResetLayout, onTogglePanel, panelVisibility, isPanelAvailable, autoActions = [],
    onPlayAutoAction, onOpenBatchAutoAction, plugins = [], onRunPluginCommand,
  } = deps;
  if (context.isBusy) return [];

  const items: CommandPaletteItem[] = [];
  const coreIds = new Set<CommandPaletteCoreCommandId>();
  const dictionaries = SEARCH_LANGUAGES.flatMap((locale) => {
    const table = locale === language ? t : allTranslations?.[locale] ?? getLoadedTranslations(locale);
    return table ? [{ locale, table }] : [];
  });
  const localized = (find: (table: Translations, locale: Language) => string) =>
    dictionaries.map(({ table, locale }) => find(table, locale));

  function add(item: Omit<CommandPaletteItem, 'categoryLabel'>, sourceAliases: readonly string[] = []) {
    const aliases = new Set([...(item.aliases ?? []), ...sourceAliases]);
    aliases.delete(item.label);
    aliases.delete('');
    items.push({ ...item, categoryLabel: t.commandPalette.categories[item.category], aliases: [...aliases] });
  }

  function addCore(item: Omit<CommandPaletteItem, 'categoryLabel'>, key: CommandPaletteCoreCommandId) {
    coreIds.add(key);
    const copy = t.commandPalette.commands[key];
    add(
      { ...item, description: item.description ?? copy.description },
      [...CORE_ALIASES[key], ...localized((table) => table.commandPalette.commands[key].label)],
    );
  }

  for (const item of coreCommands) {
    const key = item.id.split(/[:.]/u).at(-1) as CommandPaletteCoreCommandId;
    if (Object.hasOwn(t.commandPalette.commands, key)) addCore(item, key);
    else add(item);
  }

  if (onOpenFilter) {
    for (const filter of filters) {
      add({
        id: 'filter:' + filter.id,
        category: 'filter',
        label: filterLabel(filter, t, language),
        requiresCanvas: true,
        requiresEditable: true,
        disabled: isFilterAvailable ? !isFilterAvailable(filter) : !context.canEditActiveLayer && !context.canManageLayers,
        run: () => onOpenFilter(filter.id),
      }, [
        ...(filter.label && filter.source === 'builtin' ? FILTER_ALIASES[filter.label] : []),
        ...Object.values(filter.rawLabelI18n ?? {}),
        filter.rawLabel ?? '',
        ...localized((table, locale) => filterLabel(filter, table, locale)),
      ]);
    }
  }

  if (onCreateAdjustment) {
    for (const kind of ADJUSTMENT_KINDS) {
      add({
        id: 'adjustment:' + kind,
        category: 'adjustment',
        label: t.layers.adjustment.kinds[kind],
        requiresCanvas: true,
        requiresEditable: true,
        requiresManageLayer: true,
        run: () => onCreateAdjustment(kind),
      }, [...ADJUSTMENT_ALIASES[kind], ...localized((table) => table.layers.adjustment.kinds[kind])]);
    }
  }

  if (onApplyWorkspace) {
    for (const id of BUILTIN_WORKSPACE_IDS) {
      const preset = t.workspacePresets.presets[id];
      add({
        id: 'workspace:' + id,
        category: 'workspace',
        label: preset.name,
        description: preset.desc,
        active: dockLayout?.workspaceId === id,
        run: () => onApplyWorkspace(id),
      }, localized((table) => table.workspacePresets.presets[id].name));
    }
    for (const preset of customWorkspaces) {
      add({
        id: 'workspace:' + preset.id,
        category: 'workspace',
        label: preset.name,
        active: dockLayout?.workspaceId === preset.id,
        run: () => onApplyWorkspace(preset.id),
      });
    }
  }

  if (onResetLayout && !coreIds.has('resetLayout')) {
    addCore({
      id: 'workspace:resetLayout',
      category: 'workspace',
      label: t.commandPalette.commands.resetLayout.label,
      run: onResetLayout,
    }, 'resetLayout');
  }

  if (onTogglePanel) {
    for (const id of PALETTE_PANEL_IDS) {
      add({
        id: 'panel:' + id,
        category: 'panel',
        label: t.commandPalette.panels[id],
        active: panelVisibility?.[id] ?? dockLayout?.panels[id]?.visible,
        disabled: isPanelAvailable ? !isPanelAvailable(id) : undefined,
        run: () => onTogglePanel(id),
      }, [...PANEL_ALIASES[id], ...localized((table) => table.dock.panelNames[id])]);
    }
    add({
      id: 'panel:timeline',
      category: 'panel',
      label: t.animation.timeline,
      requiresCanvas: true,
      run: () => {
        if (typeof window !== 'undefined') window.dispatchEvent(new Event('atelier:toggle-timeline'));
      },
    }, ['timeline', 'animation', '時間軸', '动画时间轴', '時間軸', '逐格動畫', 'タイムライン', '匯出動畫', '导出动画', 'export animation']);
  }

  if (onPlayAutoAction) {
    for (const action of autoActions) {
      const presets = t.autoActions.presets;
      const key = action.builtinKey as keyof typeof presets | undefined;
      const preset = key && Object.hasOwn(presets, key) ? presets[key] : undefined;
      add({
        id: 'autoAction:' + action.id,
        category: 'autoAction',
        label: preset?.name ?? action.name,
        description: preset?.desc,
        requiresCanvas: true,
        requiresEditable: true,
        run: () => onPlayAutoAction(action),
      }, key && preset ? [action.name, ...localized((table) => table.autoActions.presets[key].name)] : []);
    }
  }
  if (onOpenBatchAutoAction && !coreIds.has('batchAutoAction')) {
    addCore({
      id: 'autoAction:batchAutoAction',
      category: 'autoAction',
      label: t.commandPalette.commands.batchAutoAction.label,
      run: onOpenBatchAutoAction,
    }, 'batchAutoAction');
  }

  if (onRunPluginCommand) {
    for (const { enabled, manifest } of plugins) {
      if (!enabled || !manifest.commands?.length) continue;
      if (manifest.apiVersion !== 1 && !manifest.permissions.includes('commands')) continue;
      const commands: readonly PluginCommandV2[] = manifest.commands;
      for (const command of commands) {
        add({
          id: 'plugin:' + manifest.id + ':' + command.id,
          category: 'plugin',
          label: resolvePluginText(command.label, command.i18nLabel, language),
          description: resolvePluginName(manifest, language),
          shortcut: command.suggestedShortcut,
          requiresCanvas: true,
          run: () => onRunPluginCommand(manifest.id, command.id),
        }, [command.label, ...Object.values(command.i18nLabel ?? {})]);
      }
    }
  }

  return items;
}

// Search names for locales whose dictionaries have not been loaded yet.
const CORE_ALIASES: Record<CommandPaletteCoreCommandId, readonly string[]> = {
  newCanvas: ['新建畫布', '新建画布', 'New Canvas', '新規キャンバス'],
  openProject: ['開啟專案', '打开项目', 'Open Project', 'プロジェクトを開く'],
  saveProject: ['儲存專案', '保存项目', 'Save Project', 'プロジェクトを保存'],
  saveAs: ['另存新檔', '另存为', 'Save As', '名前を付けて保存'],
  saveIncremental: ['增量存檔', '增量保存', 'Save Incremental Version', '連番で保存', 'incremental', 'version'],
  exportArtwork: ['匯出作品', '导出作品', 'Export Artwork', '作品を書き出す'],
  batchMigrateProjects: ['批次專案遷移', '批量迁移项目', 'Batch Migrate Projects', 'プロジェクトを一括移行'],
  startPages: ['轉成多頁作品', '转成多页作品', 'Turn Into Pages', '複数ページの作品にする', '多頁', '漫畫', 'pages', 'comic'],
  canvasSnapshots: ['畫布快照', '画布快照', 'Canvas Snapshots', 'キャンバスのスナップショット'],
  resizeCanvas: ['調整畫布尺寸', '调整画布尺寸', 'Resize Canvas', 'キャンバスサイズを変更'],
  undo: ['復原', '撤销', 'Undo', '元に戻す'],
  redo: ['重做', 'Redo', 'やり直す'],
  flipHorizontalView: ['水平翻轉檢視', '水平翻转视图', 'Flip View Horizontally', '表示を左右反転'],
  fitToScreen: ['適應螢幕', '适应屏幕', 'Fit to Screen', '画面に合わせる'],
  zoomIn: ['放大', 'Zoom In', '拡大'],
  zoomOut: ['縮小', '缩小', 'Zoom Out'],
  toggleSeamlessTile: ['切換無縫平鋪檢視', '切换无缝平铺视图', 'Toggle Seamless Tiling', 'シームレスタイル表示を切り替え'],
  toggleGrayscaleView: ['切換灰階檢視', '切换灰度视图', 'Toggle Grayscale View', 'グレースケール表示を切り替え', '黑白', '明暗'],
  toggleGrayscaleColorWheel: ['切換黑白色環', '切换黑白色环', 'Toggle Grayscale Color Wheel', '白黒カラーホイールを切り替え'],
  timeLapse: ['繪圖縮時回放', '绘图延时回放', 'Drawing Time-lapse', 'タイムラプス再生'],
  managePlugins: ['外掛管理', '插件管理', 'Manage Plugins', 'プラグインの管理'],
  openSettings: ['開啟設定', '打开设置', 'Open Settings', '設定を開く'],
  openHelp: ['說明', '帮助', 'Help', 'ヘルプ'],
  addRasterLayer: ['新增點陣圖層', '新建栅格图层', 'Add Raster Layer', 'ラスターレイヤーを追加'],
  addVectorLayer: ['新增向量圖層', '新建矢量图层', 'Add Vector Layer', 'ベクターレイヤーを追加'],
  duplicateLayer: ['複製圖層', '复制图层', 'Duplicate Layer', 'レイヤーを複製'],
  mergeLayerDown: ['向下合併', '向下合并', 'Merge Down', '下のレイヤーと結合'],
  deleteLayer: ['刪除圖層', '删除图层', 'Delete Layer', 'レイヤーを削除'],
  renameLayer: ['重新命名圖層', '重命名图层', 'Rename Layer', 'レイヤー名を変更'],
  groupSelectedLayers: ['群組選取圖層', '将选中图层编组', 'Group Selected Layers', '選択したレイヤーをグループ化'],
  toggleLayerVisibility: ['切換圖層顯示', '切换图层可见性', 'Toggle Layer Visibility', 'レイヤーの表示を切り替え'],
  toggleLayerLock: ['切換圖層鎖定', '切换图层锁定', 'Toggle Layer Lock', 'レイヤーのロックを切り替え'],
  invertSelection: ['反轉選區', '反转选区', 'Invert Selection', '選択範囲を反転'],
  deselect: ['取消選取', '取消选择', 'Deselect', '選択を解除'],
  copyMerged: ['合併拷貝', '合并复制', 'Copy Merged', '結合してコピー'],
  toggleQuickMask: ['切換快速遮罩', '切换快速蒙版', 'Toggle Quick Mask', 'クイックマスクを切り替え'],
  toggleTimeline: ['切換動畫時間軸', '切换动画时间轴', 'Toggle Animation Timeline', 'アニメーションタイムラインを切り替え'],
  toggleColorStudio: ['切換色彩工作室', '切换色彩工作室', 'Toggle Color Studio', 'カラースタジオを切り替え'],
  toggleRulersGuides: ['切換尺規與參考線', '切换标尺和参考线', 'Toggle Rulers and Guides', 'ルーラーとガイドを切り替え'],
  openChat: ['開啟聊天室', '打开聊天室', 'Open Room Chat', 'ルームチャットを開く'],
  toggleRoomTimer: ['切換房間計時器', '切换房间计时器', 'Toggle Room Timer', 'ルームタイマーを切り替え'],
  toggleRoomPoll: ['切換房間投票', '切换房间投票', 'Toggle Room Poll', 'ルーム投票を切り替え'],
  resetLayout: ['重設預設版面', '恢复默认布局', 'Reset Default Layout', '既定のレイアウトに戻す'],
  batchAutoAction: ['批次套用自動動作', '批量应用自动动作', 'Batch Apply Auto Actions', 'オートアクションを一括適用'],
};

const FILTER_ALIASES: Record<FilterItemKey, readonly string[]> = {
  box: ['模糊', 'Blur', 'ぼかし'],
  gaussian: ['高斯模糊', 'Gaussian Blur', 'ガウスぼかし'],
  spin: ['旋轉模糊', '旋转模糊', 'Spin Blur', '回転ぼかし'],
  posterize: ['色調分離', '色调分离', 'Posterize', 'ポスタリゼーション'],
  noise: ['雜訊', '杂色', 'Noise', 'ノイズ'],
  invert: ['負片', '负片', 'Invert', '色の反転'],
  chromatic: ['色差分離', '色差分离', 'RGB Split', 'RGBずらし'],
  halftone: ['半色調網點', '半调网点', 'Halftone Dots', '網点'],
  twirl: ['漩渦扭曲', '旋涡扭曲', 'Twirl', 'うずまき'],
  curves: ['色調曲線', '色调曲线', 'Curves', 'トーンカーブ'],
  gradient: ['漸層對應', '渐变映射', 'Gradient Map', 'グラデーションマップ'],
  colorTransfer: ['色彩參考', '色彩参考', 'Color reference', 'color transfer', 'カラー参照', '配色參考', '色調轉移'],
  liquify: ['液化', 'Liquify', 'ゆがみ'],
  meshWarp: ['網格變形', '网格变形', 'Mesh Warp', 'メッシュ変形'],
  colorAdjust: ['色彩調整', '色彩调整', 'Color Adjust', '色の調整'],
  levels: ['色階', '色阶', 'Levels', 'レベル補正'],
  grayscale: ['灰階', '灰度', 'Grayscale', 'グレースケール'],
  threshold: ['二值化', 'Threshold', '2値化'],
  lineWidth: ['線條粗細', '线条粗细', 'Line Width', '線の太さ'],
  despeckle: ['去除雜點', '去除杂点', 'Remove Specks', '小さな点の除去'],
  extractLines: ['抽取線稿', '提取线稿', 'Extract Lines', '線画の抽出'],
  lineColor: ['統一線色', '统一线色', 'Recolor Lines', '線の色を統一'],
  mosaic: ['馬賽克', '马赛克', 'Mosaic', 'モザイク'],
  glow: ['發光', '发光', 'Glow', '発光'],
  outline: ['外框線', '外框线', 'Outline', '輪郭線'],
  motionBlur: ['動態模糊', '动感模糊', 'Motion Blur', '動きのぼかし'],
  radialBlur: ['放射模糊', 'Zoom Blur', 'ズームぼかし'],
  soften: ['柔化', 'Soften', 'やわらかく'],
  wave: ['波浪', 'Wave', 'ウェーブ'],
  spherize: ['球面化', 'Spherize'],
  lensProjection: ['投影轉換', '投影转换', '鏡頭投影', '镜头投影', 'Lens Projection', 'レンズ投影', '魚眼', '鱼眼', 'fisheye', 'panorama'],
  sharpen: ['銳化', '锐化', 'Sharpen', 'シャープにする'],
  unsharp: ['進階銳化', '高级锐化', 'Fine Sharpen', '細かなシャープ'],
  monoTint: ['單色著色', '单色着色', 'Monochrome Tint', '単色カラー化'],
  smoothJaggies: ['平滑鋸齒', '平滑锯齿', 'Smooth Jaggies', 'ジャギー軽減'],
  perlinNoise: ['柏林雜訊', '柏林噪点', 'Perlin Noise', 'パーリンノイズ'],
  gridPattern: ['格線', '网格线', 'Grid', 'グリッド'],
  focusLines: ['集中線', '集中线', 'Focus Lines'],
  emboss: ['浮雕', 'Emboss', 'エンボス'],
  dropShadow: ['投影', 'Drop Shadow', 'ドロップシャドウ'],
  edgeToLineart: ['邊緣轉線稿', '边缘转线稿', 'Edge Line Art', '輪郭から線画'],
  polarCoords: ['極座標', '极坐标', 'Polar Coordinates'],
  zigzagRipple: ['鋸齒波紋', '水波纹', 'Ripple', '波紋'],
  pinch: ['捏合', '挤压', 'Pinch', 'つまみ'],
  highPass: ['高反差保留', 'High Pass', 'ハイパス'],
  bloom: ['光暈', '光晕', 'Bloom', 'ブルーム'],
  glitch: ['數位故障', '数字故障', 'Glitch', 'グリッチ'],
  bumpLighting: ['凹凸打光', 'Phong', 'Bump Lighting', '凹凸ライティング'],
  heightToNormal: ['高度轉法線', '高度转法线', 'Height to Normal', 'Normal Map', '法線マップ'],
  paletteQuantize: ['限色盤化', '限色盘化', 'Palette Quantize', '減色パレット'],
  oilPaint: ['油畫質感', '油画质感', 'Oil Paint', '油彩'],
  propagateColors: ['邊緣延色', '边缘延色', 'Propagate Colors', 'エッジ色拡張'],
  resetTransparent: ['透明雜色清零', '透明杂色清零', 'Reset Transparent', '透明ピクセル初期化'],
};

const ADJUSTMENT_ALIASES: Record<AdjustmentKind, readonly string[]> = {
  hsl: ['色相／飽和度', '色相／饱和度', 'Hue / Saturation', '色相・彩度'],
  levels: ['色階', '色阶', 'Levels', 'レベル補正'],
  curves: ['色調曲線', '色调曲线', 'Color Curves', 'トーンカーブ'],
  color_balance: ['色彩平衡', 'Color Balance', 'カラーバランス'],
  gradient_map: ['漸層對應', '渐变映射', 'Gradient Map', 'グラデーションマップ'],
  brightness_contrast: ['亮度／對比', '亮度／对比度', 'Brightness / Contrast', '明るさ・コントラスト'],
  lut: ['3D 調色檔', '3D 调色档', '3D LUT', '.cube', 'LUT'],
};

const PANEL_ALIASES: Record<PanelId, readonly string[]> = {
  navigator: ['導覽器', '导航器', 'Navigator', 'ナビゲーター'],
  info: ['資訊', '信息', 'Info', '情報'],
  color: ['色彩', '颜色', 'Color', 'カラー'],
  subView: ['子檢視', '子视图', 'Sub View', 'サブビュー'],
  mirrorView: ['同步檢視', '同步视图', 'Mirror View', '同期ビュー'],
  history: ['歷史紀錄', '历史记录', 'History', 'ヒストリー'],
  autoActions: ['自動動作', '自动动作', 'Auto Actions', 'オートアクション'],
  brushToolset: ['輔助工具', '辅助工具', 'Sub Tools', 'サブツール'],
  toolProps: ['工具選項', '工具选项', 'Tool Options', 'ツールプロパティ'],
  layers: ['圖層', '图层', 'Layers', 'レイヤー'],
  layerProps: ['圖層屬性', '图层属性', 'Layer Properties', 'レイヤープロパティ', '描邊', '描边', 'border'],
  members: ['成員', '成员', 'Members', 'メンバー'],
  oplog: ['操作日誌', '操作日志', 'Operation Log', '操作ログ'],
  quickKeys: ['快捷鍵面板', '快捷键面板', 'Quick Keys', 'クイックキー'],
  reference3d: ['3D 參考', '3D 参考', '方塊人', '方块人', '3D', 'mannequin', '3D Reference', 'デッサン人形', '模型', 'model'],
  materials: ['素材庫', '素材库', '素材', 'materials', 'assets', 'library', 'texture', '貼圖', '筆刷', '3D'],
  valuePicker: ['固定灰度取色板', '灰度', '明度', 'Value-Locked Picker', 'value picker', 'grey', '明度固定カラーピッカー'],
  swatches: ['常用色票組', '色票', '常用色板', '色板', '調色盤', 'Swatches', 'palette', 'パレット', '色見本', 'スウォッチ'],
  colorHistory: ['顏色歷史', '最近使用色彩', '颜色历史', '最近使用颜色', 'Color History', 'recent colors', '色の履歴', '最近使った色'],
  filters: ['濾鏡', '滤镜', 'Filters', 'フィルター'],
  align: ['對齊', '对齐', 'Align', '整列'],
  shots: ['鏡頭列', '镜头列', '鏡頭', 'Shots', 'shot', 'ショット'],
  celStudio: ['Animation Cel Studio', 'Cel Pool', '動畫畫格視窗'],
  onion: ['洋蔥皮', '透光台', '洋葱皮', 'Onion Skin', 'Light Table', 'オニオンスキン', 'ライトテーブル'],
};
