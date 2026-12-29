import type { Translations } from '../../locales/types';

export const SETTINGS_TAB_LABELS = {
  general: 'tabAppearance',
  workspace: 'tabWorkspace',
  drawing: 'tabDrawing',
  pressure: 'tabStylus',
  touch: 'tabTouch',
  shortcuts: 'tabShortcuts',
  backup: 'tabBackup',
  performance: 'tabPerformance',
  server: 'tabServer',
  onboarding: 'tabOnboarding',
  'cloud-sync': 'tabCloudSync',
} as const satisfies Record<string, keyof Translations['settings']>;

export type SettingsTab = keyof typeof SETTINGS_TAB_LABELS;
export const SETTINGS_TAB_IDS = Object.keys(SETTINGS_TAB_LABELS) as SettingsTab[];

export function resolveInitialSettingsTab(tab?: string | null): SettingsTab {
  return SETTINGS_TAB_IDS.find((id) => id === tab) ?? 'general';
}

export interface SettingsSection {
  id: string;
  tab: SettingsTab;
  title: string;
  description: string;
  keywords: readonly string[];
}

const systemKeywords = ['跟隨系統', '跟随系统', 'follow system', 'システムに従う', '自動偵測', '自动检测', 'auto detect', '自動検出'];

export function createSettingsSearchIndex(t: Translations): SettingsSection[] {
  const popover = t.touchUi.toolPopover;
  const popoverSearch = {
    title: popover.title, description: popover.desc,
    keywords: [popover.click, popover.longPress, popover.off, ...Object.values(popover.tabs),
      '彈出式懸浮視窗', '弹出式悬浮窗', '長按開啟', '點擊開啟', '长按打开', '点击打开', '圖層效果', '工具屬性', '图层效果', '工具属性',
      'tool popover', 'floating popover', 'long press', 'click to open', 'layer effects', 'tool properties',
      'ポップオーバー', '長押しで開く', 'タップで開く', 'レイヤー効果', 'ツールのプロパティ'],
  };
  const { settings: s, touchGestures: touch, simulatedPressure: simulated, updateNotice: update } = t;
  const d = s.searchDescriptions;
  return [
    { id: 'ui-scale', tab: 'general', title: s.uiScale, description: d.uiScale,
      keywords: ['UI scale', 'display scale', 'font size', '介面縮放', '界面缩放', '字體大小', '字体大小', '表示倍率'] },
    { id: 'theme', tab: 'general', title: s.themeColor, description: d.theme,
      keywords: [...systemKeywords, 'theme', 'light mode', 'dark mode', 'accent color', 'font', 'typeface', '主題', '主题', '深色', '淺色', '浅色', 'テーマ', '配色', '字型', '字体', 'フォント', '手寫', '圓體', '粗體'] },
    { id: 'motion', tab: 'general', title: s.motionTitle, description: s.motionDesc,
      keywords: ['reduced motion', 'animation', '動畫', '动画', '減少動態', '减少动态', 'アニメーション'] },
    { id: 'language', tab: 'general', title: s.language, description: d.language,
      keywords: [...systemKeywords, 'language', 'locale', '語言', '语言', '言語', '繁體中文', '简体中文', 'English', '日本語'] },
    { id: 'panels', tab: 'workspace', title: s.panelsTitle, description: d.panels,
      keywords: ['workspace layout', 'panel visibility', 'reset layout', '工作區', '工作区', '面板', '重設排版', '重置布局', 'パネル', 'レイアウト'] },
    { id: 'canvas-cursor', tab: 'workspace', title: s.canvasCursorTitle, description: s.showBrushCrosshairDesc,
      keywords: ['crosshair', 'brush cursor', 'arrow', 'cursor', s.showBrushCrosshair, s.canvasCursorStyle, '十字游標', '十字光标', '十字カーソル', '箭頭', '游標樣式'] },
    { id: 'desktop-popup-palette', tab: 'workspace', title: s.popupPaletteTitle, description: s.popupPaletteEnabledDesc,
      keywords: ['popup palette', 'right-click', 'pen side button', s.popupPaletteTriggerRightClick, s.popupPaletteTriggerPenSide, '調色盤', '调色盘', '右鍵', '右键', '右クリック'] },
    { id: 'workspace-tool-popover', tab: 'workspace', ...popoverSearch },
    { id: 'quickshape', tab: 'drawing', title: s.quickShapeTitle, description: s.quickShapeEnabledDesc,
      keywords: ['QuickShape', 'hold to snap', 'shape correction', '按住拉直', '形狀修正', '形状修正', '図形補正', '停筆變形', '停笔成型', s.quickShapeDelayLabel, s.quickShapeSensitivity, s.quickShapeKindsLabel, s.quickShapeEditAfterLift] },
    { id: 'wheel-rotation', tab: 'drawing', title: s.wheelRotationTitle, description: d.wheelRotation,
      keywords: ['wheel rotation', 'rotate canvas', 'rotation angle', s.shiftWheelRotation, s.ctrlShiftWheelRotation, '滾輪旋轉', '滚轮旋转', 'ホイール回転'] },
    { id: 'color-wheel', tab: 'drawing', title: s.colorWheelTitle, description: s.colorWheelDesc,
      keywords: ['color wheel', 'hue ring', 'start angle', 'red position', s.colorWheelStartAngle, '色環', '色环', '色相環', '色相环', 'カラーサークル', '色相リング', '角度'] },
    { id: 'colordrop', tab: 'drawing', title: t.colorDrop.settingsTitle, description: t.colorDrop.settingsDesc,
      keywords: ['ColorDrop', 'color drop', 'fill', 'gap closing', 'threshold', 'reference layer', '填色', '拖色', '缺口', '容差', '參考圖層', '参考图层', '塗りつぶし'] },
    { id: 'tablet-input', tab: 'pressure', title: s.tabletInput, description: d.tabletInput,
      keywords: ['WinTab', 'Windows Ink', 'tablet input driver', 'Samsung DeX', 'Huion', 'Wacom', s.pressureTouchAsStylus, '驅動程式', '驱动程序', 'ドライバー', '電繪螢幕', '数位屏', '液晶タブレット'] },
    { id: 'simulated-pressure', tab: 'pressure', title: simulated.title, description: simulated.description,
      keywords: ['mouse', 'simulated pressure', 'finger drawing', '滑鼠', '鼠标', 'マウス', '模擬感壓', '模拟压感', '疑似筆圧', simulated.touch, simulated.mouse] },
    { id: 'pressure-test', tab: 'pressure', title: s.stylusPressure, description: s.stylusTestPrompt,
      keywords: ['stylus pressure', 'pressure curve', 'live test', 'Apple Pencil', 'Wacom', s.pressureCurve, '壓感曲線', '压感曲线', '筆壓測試', '笔压测试', '筆圧カーブ'] },
    { id: 'touch-gestures', tab: 'touch', title: touch.sectionTitle, description: touch.sectionDesc,
      keywords: ['touch gestures', 'palm rejection', 'predicted stroke', 'simple mode', 'handedness',
        'two-finger undo', 'three-finger redo', 'four-finger fullscreen', '防誤觸', '防误触', 'パームリジェクション',
        '雙指復原', '双指撤销', '三指重做', '手指繪圖鎖定', '手指绘图锁定', '簡潔模式', '简洁模式',
        touch.quickPinchToFit, touch.fourFingerFullscreen, touch.rapidUndoRedoHold, touch.threeFingerCopyPaste,
        touch.longPressAction, touch.longPressDelay, touch.singleFingerMode, touch.palmRejection,
        touch.predictedStroke, t.simpleMode.setting, t.simpleMode.handFlip] },
    { id: 'tool-popover', tab: 'touch', ...popoverSearch },
    { id: 'touch-tool-strip', tab: 'touch', title: t.touchUi.floatingBars.title, description: t.touchUi.floatingBars.edit,
      keywords: ['懸浮條', '多懸浮條', '簡單模式編輯', '四周移動', '悬浮条', 'floating bars', 'simple mode', 'フローティングバー', 'toolbar', 'tool strip', 'tool order', 'hide tools', '工具列', '工具栏', 'ツールバー', t.touchUi.toolStripTop, t.touchUi.toolStripPick] },
    { id: 'shortcuts', tab: 'shortcuts', title: s.shortcutCustomTitle, description: s.shortcutCustomDesc,
      keywords: ['shortcuts', 'hotkeys', 'keybindings', '快捷鍵', '快捷键', 'ショートカット', s.shortcutSearch,
        s.shortcutCatToolCategories, s.shortcutCatSubTools, s.shortcutCatLayers, s.shortcutCatFilterTransform,
        s.shortcutCatAssistStudio, s.shortcutCatEdit, s.shortcutCatViewVoice, s.shortcutCatPlugins] },
    { id: 'spring-tool-keys', tab: 'shortcuts', title: s.springToolKeys, description: s.springToolKeysDesc,
      keywords: ['spring', 'hold', 'temporary tool', '長按', '长按', '暫時切換', '临时切换', '長押し', '一時切替'] },
    { id: 'tourbox', tab: 'shortcuts', title: s.tourboxTitle, description: s.tourboxDesc,
      keywords: ['TourBox', 'TourBox Console'] },
    { id: 'tablet-express-keys', tab: 'shortcuts', title: t.expressKeys.title, description: t.expressKeys.desc,
      keywords: ['express keys', 'dial', 'wheel', 'Huion', 'Wacom', 'Samsung DeX', '側面按鍵', '侧面按键', '滾輪', '滚轮', '側面キー', 'ダイヤル', t.expressKeys.captureButton] },
    { id: 'gamepad', tab: 'shortcuts', title: t.gamepad.title, description: t.gamepad.desc,
      keywords: ['gamepad', 'controller', 'joystick', 'Xbox', 'PlayStation', 'Switch Pro', '手把', '手柄', '搖桿', '摇杆', 'ゲームパッド', 'コントローラー', t.gamepad.shiftButton] },
    { id: 'autosave', tab: 'backup', title: s.autosaveTitle, description: s.autosaveEnabledDesc,
      keywords: ['auto-save', 'autosave', 'backup', 'recovery', 'restore', '自動存檔', '自动保存', '備份', '备份', '還原', '恢复', '自動保存', 'バックアップ', s.autosaveDirLabel] },
    { id: 'software-updates', tab: 'backup', title: update.settingsTitle, description: update.autoCheckToggle,
      keywords: ['software updates', 'update', 'check for updates', '更新', '軟體更新', '软件更新', 'アップデート', update.checkNow, 'offline', '離線', '离线', 'オフライン', t.webApp.settingsTitle, t.webApp.pace] },
    { id: 'resource-monitor', tab: 'performance', title: s.perfMonitorTitle, description: s.perfMonitorDesc,
      keywords: ['VRAM', 'GPU', 'storage quota', 'resource monitor', '顯示記憶體', '显存', '資源監控', '资源监控', 'リソースモニター', s.perfVramLabel] },
    { id: 'undo-memory', tab: 'performance', title: s.perfUndoBudgetTitle, description: s.perfUndoBudgetDesc,
      keywords: ['undo memory', 'memory budget', '復原記憶體', '撤销内存', '取り消しメモリ'] },
    { id: 'performance-status-bar', tab: 'performance', title: s.perfStatusBarToggle, description: s.perfStatusBarDesc,
      keywords: ['status bar', 'performance overlay', '狀態列', '状态栏', 'ステータスバー'] },
    { id: 'navigation-preview', tab: 'performance', title: s.perfNavigationDraftToggle, description: s.perfNavigationDraftDesc,
      keywords: ['navigation preview', 'mipmap', 'large canvas', '大畫布', '大画布', '大きなキャンバス', 'プレビュー'] },
    { id: 'selection-ants', tab: 'performance', title: s.perfAnimateSelectionAntsToggle, description: s.perfAnimateSelectionAntsDesc,
      keywords: ['selection ants', 'marching ants', '選取螞蟻線', '选区蚂蚁线', '選択範囲の点線'] },
    { id: 'diagnostics', tab: 'performance', title: s.diagnosticsTitle, description: s.diagnosticsDesc,
      keywords: ['diagnostics', 'bug report', 'log', '回報問題', '反馈问题', '錯誤紀錄', '错误记录', '不具合', 'ログ'] },
    { id: 'onboarding-guide', tab: 'onboarding', title: s.tabOnboarding, description: t.onboarding.modules.quickStart.name,
      keywords: ['骨骼', '2D 骨骼', '骨架動畫', '攝影機', '2D 攝影機', '透視尺規', '透視尺', '3D 透視', '3D透視', '消失點', '焦距',
        '骨骼动画', '摄影机', '2D 摄影机', '透视尺规', '透视尺', '3D 透视', '3D透视', '消失点',
        'skeleton', 'rig', 'bone', 'camera', '2D camera', 'perspective ruler', '3D perspective', 'vanishing point',
        'ボーン', '骨格', 'カメラ', 'パース定規', '3D パース', '3Dパース',
        '新手教學', '快速上手', '教學', '動畫', '自動上色', '自動中割', '燙金', '圖層效果',
        '新手教学', '动画', '自动上色', '自动中割', '烫金', '图层效果', 'tutorial', 'onboarding', 'quick start',
        'animation', 'auto-color', 'in-between', 'foil', 'layer effects', 'チュートリアル', 'アニメ', '自動彩色', '中割り', '箔押し', 'レイヤー効果'] },
    { id: 'server-url', tab: 'server', title: s.serverConfig, description: s.serverRemoteDesc,
      keywords: ['server URL', 'API endpoint', '伺服器位址', '服务器地址', 'サーバーのアドレス', s.serverUrl] },
    { id: 'web-portal', tab: 'server', title: s.webPortalLabel, description: s.webPortalDesc,
      keywords: ['web portal', 'HTTPS tunnel', 'Cloudflare', '入口網址', '入口网址', 'ポータル'] },
    { id: 'turn', tab: 'server', title: t.p2p.turnSectionTitle, description: t.p2p.turnSectionDesc,
      keywords: ['TURN', 'STUN', 'P2P', 'ICE', 'signaling', '訊號伺服器', '信令服务器', 'シグナリング'] },
    { id: 'cloud-sync', tab: 'cloud-sync', title: s.tabCloudSync, description: s.cloudSyncSearchDesc,
      keywords: ['cloud sync', 'WebDAV', 'Google Drive', 'sync folder', '雲端同步', '云端同步', '同步資料夾', '同步文件夹', 'クラウド同期', '同期フォルダー'] },
  ];
}

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().trim();

export function searchSettingsSections(sections: readonly SettingsSection[], query: string): SettingsSection[] {
  const terms = normalize(query).split(/[\s,，、]+/).filter(Boolean);
  if (terms.length === 0) return [];

  return sections.flatMap((section) => {
    const title = normalize(section.title);
    const keywords = section.keywords.map(normalize);
    const description = normalize(section.description);
    let score = 0;
    for (const term of terms) {
      if (title === term || keywords.includes(term)) score += 4;
      else if (title.includes(term)) score += 3;
      else if (keywords.some((keyword) => keyword.includes(term))) score += 2;
      else if (description.includes(term)) score += 1;
      else return [];
    }
    return [{ section, score }];
  }).sort((a, b) => b.score - a.score).map(({ section }) => section);
}
