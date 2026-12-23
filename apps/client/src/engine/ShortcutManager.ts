/**
 * AtelierSync Customizable Keybinding & Shortcut Engine
 * Supports standard tools, tablet auxiliary expresskeys, single-key hotkeys, and combinations.
 */

import type { Language } from '../locales';
import { resolvePluginName, resolvePluginText } from '../plugins/pluginApi';
import type { InstalledPlugin } from '../plugins/pluginStore';

export type ShortcutCategory = 'toolbox' | 'layers' | 'filters' | 'studio' | 'actions' | 'navigation' | 'voice' | 'plugins';

export const makePluginCommandShortcutId = (pluginId: string, commandId: string) =>
  `plugin:${pluginId}:cmd:${commandId}`;

export const makePluginPanelShortcutId = (pluginId: string, panelId: string) =>
  `plugin:${pluginId}:panel:${panelId}`;

export const makePluginToolShortcutId = (pluginId: string, toolId: string) =>
  `plugin:${pluginId}:tool:${toolId}`;

export type ParsedPluginShortcutId =
  | { kind: 'command'; pluginId: string; commandId: string }
  | { kind: 'panel'; pluginId: string; panelId: string }
  | { kind: 'tool'; pluginId: string; toolId: string };

export function normalizeSuggestedShortcut(raw: string | undefined): string {
  if (!raw) return '';
  const parts = raw
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return '';
  const key = parts[parts.length - 1];
  const rawMods = new Set(parts.slice(0, -1).map((m) => (m === 'Ctrl' ? 'Control' : m)));
  const ordered: string[] = [];
  for (const mod of ['Control', 'Meta', 'Alt', 'Shift']) {
    if (rawMods.has(mod)) ordered.push(mod);
  }
  ordered.push(key);
  return ordered.join('+');
}

export function parsePluginShortcutId(actionId: string): ParsedPluginShortcutId | null {
  if (!actionId.startsWith('plugin:')) return null;
  const cmdMarker = ':cmd:';
  const cmdIdx = actionId.lastIndexOf(cmdMarker);
  if (cmdIdx > 'plugin:'.length) {
    const pluginId = actionId.slice('plugin:'.length, cmdIdx);
    const commandId = actionId.slice(cmdIdx + cmdMarker.length);
    if (pluginId && commandId) return { kind: 'command', pluginId, commandId };
  }
  const panelMarker = ':panel:';
  const panelIdx = actionId.lastIndexOf(panelMarker);
  if (panelIdx > 'plugin:'.length) {
    const pluginId = actionId.slice('plugin:'.length, panelIdx);
    const panelId = actionId.slice(panelIdx + panelMarker.length);
    if (pluginId && panelId) return { kind: 'panel', pluginId, panelId };
  }
  const toolMarker = ':tool:';
  const toolIdx = actionId.lastIndexOf(toolMarker);
  if (toolIdx > 'plugin:'.length) {
    const pluginId = actionId.slice('plugin:'.length, toolIdx);
    const toolId = actionId.slice(toolIdx + toolMarker.length);
    if (pluginId && toolId) return { kind: 'tool', pluginId, toolId };
  }
  return null;
}

export interface ShortcutItem {
  id: string;
  category: ShortcutCategory;
  toolScope?: 'category' | 'subtool';
  name: string;
  description: string;
  defaultCombo: string; // e.g. "KeyB", "Control+KeyZ", "F2", "BracketRight"
  currentCombo: string;
}

export const DEFAULT_SHORTCUTS: ShortcutItem[] = [
  // 1. Toolbox Tools (工具箱核心工具)
  {
    id: 'tool_brush',
    category: 'toolbox',
    toolScope: 'category',
    name: '繪畫分類 (Paint)',
    description: '切回上次使用的繪畫工具，重複按下可循環切換筆刷／鉛筆',
    defaultCombo: 'KeyB',
    currentCombo: 'KeyB',
  },
  {
    id: 'tool_pencil',
    category: 'toolbox',
    toolScope: 'subtool',
    name: '鉛筆工具 (Pencil)',
    description: '切換至二值化硬邊鉛筆',
    defaultCombo: 'KeyP',
    currentCombo: 'KeyP',
  },
  {
    id: 'tool_eraser',
    category: 'toolbox',
    toolScope: 'category',
    name: '橡皮擦 (Eraser)',
    description: '切換至即時透明擦除模式',
    defaultCombo: 'KeyE',
    currentCombo: 'KeyE',
  },
  {
    id: 'tool_eyedropper',
    category: 'toolbox',
    toolScope: 'category',
    name: '吸色滴管 (Eyedropper)',
    description: '吸取畫布目前位置的像素顏色',
    defaultCombo: 'KeyI',
    currentCombo: 'KeyI',
  },
  {
    id: 'tool_bucket',
    category: 'toolbox',
    toolScope: 'category',
    name: '填充分類 (Fill)',
    description: '切回上次使用的填充工具，重複按下可循環切換五個填充子工具',
    defaultCombo: 'KeyG',
    currentCombo: 'KeyG',
  },
  {
    id: 'tool_magic_wand',
    category: 'toolbox',
    toolScope: 'subtool',
    name: '魔術棒 (Magic Wand)',
    description: '自動選取連續或全局相似色塊',
    defaultCombo: 'KeyW',
    currentCombo: 'KeyW',
  },
  {
    id: 'tool_lasso',
    category: 'toolbox',
    toolScope: 'category',
    name: '選取分類 (Selection)',
    description: '重複按下可循環切換矩形選框／橢圓選框／套索／多邊形套索／魔術棒／選取筆／選取橡皮擦',
    defaultCombo: 'KeyL',
    currentCombo: 'KeyL',
  },
  {
    id: 'tool_select_rect',
    category: 'toolbox',
    toolScope: 'subtool',
    name: '矩形選框 (Rect Marquee)',
    description: '拖曳矩形選框',
    defaultCombo: 'Shift+KeyM',
    currentCombo: 'Shift+KeyM',
  },
  {
    id: 'tool_select_ellipse',
    category: 'toolbox',
    toolScope: 'subtool',
    name: '橢圓選框 (Ellipse Marquee)',
    description: '拖曳橢圓選框',
    defaultCombo: '',
    currentCombo: '',
  },
  {
    id: 'tool_select_polygon',
    category: 'toolbox',
    toolScope: 'subtool',
    name: '多邊形套索 (Polygonal Lasso)',
    description: '點擊新增頂點以建立多邊形選區',
    defaultCombo: 'Shift+KeyL',
    currentCombo: 'Shift+KeyL',
  },
  {
    id: 'tool_select_brush',
    category: 'toolbox',
    toolScope: 'subtool',
    name: '選取筆 (Selection Pen)',
    description: '塗繪以加入選取範圍',
    defaultCombo: '',
    currentCombo: '',
  },
  {
    id: 'tool_select_eraser',
    category: 'toolbox',
    toolScope: 'subtool',
    name: '選取橡皮擦 (Selection Eraser)',
    description: '擦除部分選取範圍',
    defaultCombo: '',
    currentCombo: '',
  },
  {
    id: 'tool_object_select',
    category: 'toolbox',
    toolScope: 'category',
    name: '物件選取 (Object Select)',
    description: '選取並在畫布上直接調整 3D 物件與攝影機視角',
    defaultCombo: 'Alt+KeyO',
    currentCombo: 'Alt+KeyO',
  },
  {
    id: 'tool_ruler',
    category: 'toolbox',
    toolScope: 'category',
    name: '尺規工具 (Ruler)',
    description: '切換透視、對稱、輔助線、廣角／魚眼／小星球與圓形／平行尺規',
    defaultCombo: 'Alt+KeyR',
    currentCombo: 'Alt+KeyR',
  },
  {
    id: 'tool_transform',
    category: 'toolbox',
    toolScope: 'category',
    name: '變形分類 (Transform)',
    description: '自由變形目前選區或圖層上的內容',
    defaultCombo: 'Control+KeyT',
    currentCombo: 'Control+KeyT',
  },
  {
    id: 'tool_smart_fill',
    category: 'toolbox',
    toolScope: 'subtool',
    name: '智能填色 (Smart Enclose & Fill)',
    description: '套索圈選線稿區域自動閉合上色',
    defaultCombo: 'KeyF',
    currentCombo: 'KeyF',
  },
  {
    id: 'tool_paint_unfilled',
    category: 'toolbox',
    toolScope: 'subtool',
    name: '間隙填充筆 (Paint Unfilled Area)',
    description: '刷過線稿的封閉空隙以填色',
    defaultCombo: '',
    currentCombo: '',
  },
  {
    id: 'tool_vector_pen',
    category: 'toolbox',
    toolScope: 'category',
    name: '向量分類 (Vector)',
    description: '切回上次使用的向量工具，重複按下可循環切換六個向量子工具',
    defaultCombo: 'KeyV',
    currentCombo: 'KeyV',
  },
  {
    id: 'tool_vector_reshape',
    category: 'toolbox',
    toolScope: 'subtool',
    name: '向量節點修線 (Vector Reshape)',
    description: '捏合修線、節點拖曳與線寬動態加粗變細',
    defaultCombo: 'KeyY',
    currentCombo: 'KeyY',
  },
  {
    id: 'tool_hand',
    category: 'toolbox',
    toolScope: 'category',
    name: '手形平移 (Hand / Pan)',
    description: '快速平移漫遊畫布視口',
    defaultCombo: 'KeyH',
    currentCombo: 'KeyH',
  },
  {
    id: 'tool_gradient',
    category: 'toolbox',
    toolScope: 'category',
    name: '漸層工具 (Gradient)',
    description: '拖曳拉出線性或放射漸層',
    defaultCombo: 'Shift+KeyG',
    currentCombo: 'Shift+KeyG',
  },
  {
    id: 'tool_shape',
    category: 'toolbox',
    toolScope: 'category',
    name: '圖形與漫畫分類 (Shapes & Comic)',
    description: '重複按下可循環切換形狀／文字／對話氣泡／漫畫分格／動畫',
    defaultCombo: 'KeyU',
    currentCombo: 'KeyU',
  },
  {
    id: 'tool_text',
    category: 'toolbox',
    toolScope: 'category',
    name: '文字工具 (Text)',
    description: '在畫布上放置文字',
    defaultCombo: 'KeyT',
    currentCombo: 'KeyT',
  },
  {
    id: 'tool_smudge',
    category: 'toolbox',
    toolScope: 'category',
    name: '混色修整分類 (Blend & Liquify)',
    description: '重複按下可循環切換揉色／模糊／液化',
    defaultCombo: 'KeyR',
    currentCombo: 'KeyR',
  },
  {
    id: 'tool_blur',
    category: 'toolbox',
    toolScope: 'subtool',
    name: '模糊 (Blur)',
    description: '局部模糊塗抹處',
    defaultCombo: 'Shift+KeyB',
    currentCombo: 'Shift+KeyB',
  },
  {
    id: 'tool_liquify',
    category: 'toolbox',
    toolScope: 'subtool',
    name: '液化 (Liquify)',
    description: '推拉、膨脹、縮小或旋轉像素',
    defaultCombo: '',
    currentCombo: '',
  },
  {
    id: 'tool_vector_bezier',
    category: 'toolbox',
    toolScope: 'subtool',
    name: '鋼筆／連續曲線 (Bézier Pen)',
    description: '點擊放尖角節點、拖曳拉出平滑曲線',
    defaultCombo: 'Shift+KeyV',
    currentCombo: 'Shift+KeyV',
  },
  {
    id: 'tool_vector_edit',
    category: 'toolbox',
    toolScope: 'subtool',
    name: '向量節點編輯 (Direct Selection)',
    description: '拖曳向量節點與控制桿、切換尖角／平滑',
    defaultCombo: 'KeyA',
    currentCombo: 'KeyA',
  },
  {
    id: 'tool_vector_width',
    category: 'toolbox',
    toolScope: 'subtool',
    name: '向量線寬修正 (Vector Width)',
    description: '塗過的向量線段加粗或變細',
    defaultCombo: 'Shift+KeyW',
    currentCombo: 'Shift+KeyW',
  },
  {
    id: 'tool_vector_eraser',
    category: 'toolbox',
    toolScope: 'subtool',
    name: '向量橡皮擦 (Vector Eraser)',
    description: '擦除向量線到交點或整條刪除',
    defaultCombo: 'Shift+KeyE',
    currentCombo: 'Shift+KeyE',
  },
  {
    id: 'tool_comic_balloon',
    category: 'toolbox',
    toolScope: 'category',
    name: '對話氣泡 (Balloon)',
    description: '放置漫畫對話氣泡',
    defaultCombo: '',
    currentCombo: '',
  },
  {
    id: 'tool_comic_panel',
    category: 'toolbox',
    toolScope: 'subtool',
    name: '漫畫分格 (Panel)',
    description: '拖曳切割漫畫分格',
    defaultCombo: 'KeyK',
    currentCombo: 'KeyK',
  },
  {
    id: 'tool_resize',
    category: 'toolbox',
    toolScope: 'subtool',
    name: '調整畫布 (Resize Canvas)',
    description: '開啟畫布解析度與尺寸調整對話盒',
    defaultCombo: 'Control+Alt+KeyR',
    currentCombo: 'Control+Alt+KeyR',
  },

  // 2. Layer & Group Operations (圖層與圖層組管理)
  {
    id: 'action_layer_rename',
    category: 'layers',
    name: '重命名圖層 / 圖層組 (Rename)',
    description: '快速就地修改當前選中圖層或圖層組名稱 (同 F2 / 雙擊)',
    defaultCombo: 'F2',
    currentCombo: 'F2',
  },
  {
    id: 'action_layer_search',
    category: 'layers',
    name: '圖層搜尋 (Layer Search)',
    description: '開關圖層面板的搜尋與篩選列',
    defaultCombo: 'Control+Shift+KeyF',
    currentCombo: 'Control+Shift+KeyF',
  },
  {
    id: 'action_layer_new_raster',
    category: 'layers',
    name: '新建點陣圖層 (New Raster Layer)',
    description: '在當前選擇圖層上方建立點陣圖層並直接開始繪畫',
    defaultCombo: 'Control+Shift+KeyN',
    currentCombo: 'Control+Shift+KeyN',
  },
  {
    id: 'action_layer_new_vector',
    category: 'layers',
    name: '新建向量線稿圖層 (New Vector Layer)',
    description: '在當前選擇圖層上方建立向量線稿圖層 (具備修線與交點消除)',
    defaultCombo: 'Control+Alt+KeyN',
    currentCombo: 'Control+Alt+KeyN',
  },
  {
    id: 'action_layer_new_group',
    category: 'layers',
    name: '群組圖層 (Group Layers)',
    description: '把選取的圖層（沒有多選時是目前圖層）放進新的圖層組；只能群組自己的圖層',
    defaultCombo: 'Control+KeyG',
    currentCombo: 'Control+KeyG',
  },
  {
    id: 'action_layer_merge_down',
    category: 'layers',
    name: '向下合併 (Merge Down)',
    description: '把目前圖層合併到下面一層；兩層都要是自己的圖層',
    defaultCombo: 'Control+KeyE',
    currentCombo: 'Control+KeyE',
  },
  {
    id: 'action_layer_copy',
    category: 'layers',
    name: '複製圖層 (Copy Layer)',
    description: '把目前圖層（含蒙版、圖層組內容）記起來，可以貼到這張或其他畫布',
    defaultCombo: 'Control+Alt+KeyC',
    currentCombo: 'Control+Alt+KeyC',
  },
  {
    id: 'action_layer_paste',
    category: 'layers',
    name: '貼上圖層 (Paste Layer)',
    description: '把複製的圖層貼成新圖層，放在目前圖層上方（貼上的是你的圖層）',
    defaultCombo: 'Control+Alt+KeyV',
    currentCombo: 'Control+Alt+KeyV',
  },
  {
    id: 'action_layer_duplicate',
    category: 'layers',
    name: '製作圖層副本 (Duplicate Layer)',
    description: '複製並馬上貼上目前圖層',
    defaultCombo: 'Control+KeyJ',
    currentCombo: 'Control+KeyJ',
  },
  {
    id: 'action_layer_toggle_clip',
    category: 'layers',
    name: '切換剪裁遮罩 (Toggle Clipping Mask)',
    description: '切換以下方圖層為剪裁遮罩 (依下方圖層形狀剪裁)',
    defaultCombo: 'Control+Alt+KeyG',
    currentCombo: 'Control+Alt+KeyG',
  },
  {
    id: 'action_layer_toggle_alpha',
    category: 'layers',
    name: '切換鎖定透明度 (Toggle Alpha Lock)',
    description: '鎖定透明度保護，僅在已有畫筆像素上作畫 (🔒α)',
    defaultCombo: 'Slash',
    currentCombo: 'Slash',
  },
  {
    id: 'action_layer_toggle_vis',
    category: 'layers',
    name: '切換圖層可見度 (Toggle Visibility)',
    description: '隱藏或顯示當前選中的圖層',
    defaultCombo: 'Control+Comma',
    currentCombo: 'Control+Comma',
  },
  {
    id: 'action_layer_toggle_lock',
    category: 'layers',
    name: '切換圖層鎖定 (Toggle Layer Lock)',
    description: '防止誤觸修改當前圖層',
    defaultCombo: 'Control+KeyL',
    currentCombo: 'Control+KeyL',
  },
  {
    id: 'action_layer_move_up',
    category: 'layers',
    name: '向上移一層 (Move Layer Up)',
    description: '將當前圖層在圖層樹中向上提升一層',
    defaultCombo: 'Control+BracketRight',
    currentCombo: 'Control+BracketRight',
  },
  {
    id: 'action_layer_move_down',
    category: 'layers',
    name: '向下移一層 (Move Layer Down)',
    description: '將當前圖層在圖層樹中向下降低一層',
    defaultCombo: 'Control+BracketLeft',
    currentCombo: 'Control+BracketLeft',
  },
  {
    id: 'action_layer_select_above',
    category: 'layers',
    name: '選擇上一層圖層 (Select Layer Above)',
    description: '將作畫焦點切換至上方圖層',
    defaultCombo: 'Alt+BracketRight',
    currentCombo: 'Alt+BracketRight',
  },
  {
    id: 'action_layer_select_below',
    category: 'layers',
    name: '選擇下一層圖層 (Select Layer Below)',
    description: '將作畫焦點切換至下方圖層',
    defaultCombo: 'Alt+BracketLeft',
    currentCombo: 'Alt+BracketLeft',
  },
  {
    id: 'action_layer_delete',
    category: 'layers',
    name: '刪除當前圖層 (Delete Layer)',
    description: '刪除目前選中的圖層或圖層組（Delete 單鍵留給清除選取內容，避免誤刪整層）',
    defaultCombo: 'Control+Delete',
    currentCombo: 'Control+Delete',
  },

  // 3. Color & Advanced Filters (調色與專業濾鏡)
  {
    id: 'action_filter_color_adjust',
    category: 'filters',
    name: '色彩調整 (Color Adjust)',
    description: '開啟圖層濾鏡的色彩調整（亮度、對比、色相、飽和度等）',
    defaultCombo: 'Control+KeyU',
    currentCombo: 'Control+KeyU',
  },
  {
    id: 'action_filter_curves',
    category: 'filters',
    name: 'RGB / 亮度色階曲線 (Color Curves)',
    description: '開啟貝茲曲線色階調節器 (支援 RGB / 各通道直方圖)',
    defaultCombo: 'Control+KeyM',
    currentCombo: 'Control+KeyM',
  },
  {
    id: 'action_filter_gradient_map',
    category: 'filters',
    name: '漸層對應濾鏡 (Gradient Map)',
    description: '套用日落、賽博龐克、水墨等高階漸層對應',
    defaultCombo: 'Control+Alt+KeyM',
    currentCombo: 'Control+Alt+KeyM',
  },
  {
    id: 'action_filter_liquify',
    category: 'filters',
    name: '液化筆刷 (Liquify Filter)',
    description: 'GPU WebGL 高速網格推抹液化微調五官與形體',
    defaultCombo: 'Control+Shift+KeyX',
    currentCombo: 'Control+Shift+KeyX',
  },
  {
    id: 'action_filter_mesh_warp',
    category: 'filters',
    name: '網格變形 (Mesh Warp)',
    description: '自由網格節點非線性幾何扭曲',
    defaultCombo: 'Control+Shift+KeyT',
    currentCombo: 'Control+Shift+KeyT',
  },
  {
    id: 'action_filter_puppet_warp',
    category: 'filters',
    name: '操控變形 (Puppet Warp)',
    description: '用釘點拖曳與旋轉選區或圖層',
    defaultCombo: 'Control+Alt+KeyP',
    currentCombo: 'Control+Alt+KeyP',
  },
  {
    id: 'action_filter_free_transform',
    category: 'filters',
    name: '自由變形 (Free Transform)',
    description: '縮放、等比拉伸、旋轉當前選區或圖層',
    defaultCombo: '',
    currentCombo: '',
  },
  {
    id: 'action_filter_screentone',
    category: 'filters',
    name: '切換漫畫網點 (Toggle Screentone)',
    description: '切換當前圖層即時 GPU 半色調漫畫黑白網點',
    defaultCombo: 'Control+Alt+KeyS',
    currentCombo: 'Control+Alt+KeyS',
  },

  // 4. Creative Studio & Auxiliary Views (創作工作室與輔助工具)
  {
    id: 'action_studio_ruler',
    category: 'studio',
    name: '透視與對稱尺規 (Ruler Controls)',
    description: '開啟兩點透視、三點透視、同心圓與多軸鏡像對稱尺規',
    defaultCombo: 'Control+KeyR',
    currentCombo: 'Control+KeyR',
  },
  {
    id: 'action_studio_timeline',
    category: 'studio',
    name: '逐幀動畫時間軸 (Animation Timeline)',
    description: '開啟手繪手翻動畫時間軸與洋蔥皮播放器',
    defaultCombo: 'Control+Shift+KeyA',
    currentCombo: 'Control+Shift+KeyA',
  },
  {
    id: 'action_studio_comic',
    category: 'studio',
    name: '漫畫分鏡與氣泡 (Comic Studio)',
    description: '多格漫畫分鏡切割、對話氣泡拖曳與文字編輯',
    defaultCombo: 'Control+Shift+KeyK',
    currentCombo: 'Control+Shift+KeyK',
  },
  {
    id: 'action_studio_history',
    category: 'studio',
    name: '時光膠囊回放 (Time Capsule)',
    description: '畫布歷史錄影高倍速縮時攝影播放',
    defaultCombo: 'Control+Shift+KeyH',
    currentCombo: 'Control+Shift+KeyH',
  },
  {
    id: 'action_color_toggle_transparent',
    category: 'studio',
    name: '切換描繪色 / 透明色 (Toggle Transparent Color)',
    description: '在目前的描繪色和透明色之間切換',
    defaultCombo: 'KeyC',
    currentCombo: 'KeyC',
  },
  {
    id: 'action_studio_color_wheel',
    category: 'studio',
    name: 'HSV 專業調色盤 (Color Wheel Studio)',
    description: '開啟 HSV 專業色輪工作室與混色盤',
    defaultCombo: 'KeyS',
    currentCombo: 'KeyS',
  },
  {
    id: 'action_studio_navigator',
    category: 'studio',
    name: '導航器 (Navigator)',
    description: '切換導航器面板',
    defaultCombo: 'Alt+Shift+KeyN',
    currentCombo: 'Alt+Shift+KeyN',
  },
  {
    id: 'action_studio_subview',
    category: 'studio',
    name: '子視圖 (Sub View)',
    description: '切換子視圖面板',
    defaultCombo: 'Control+Shift+KeyR',
    currentCombo: 'Control+Shift+KeyR',
  },
  {
    id: 'action_studio_mirror_view',
    category: 'studio',
    name: '同步檢視窗 (Mirror View)',
    description: '開關同步檢視窗面板',
    defaultCombo: 'Alt+Shift+KeyM',
    currentCombo: 'Alt+Shift+KeyM',
  },
  {
    id: 'action_studio_history_panel',
    category: 'studio',
    name: '歷史紀錄 (History)',
    description: '開關歷史紀錄面板',
    defaultCombo: 'Alt+Shift+KeyH',
    currentCombo: 'Alt+Shift+KeyH',
  },
  {
    id: 'action_studio_popup_palette',
    category: 'studio',
    name: '快顯輪盤 (Pop-up Palette)',
    description: '喚出桌面快顯輪盤',
    defaultCombo: 'Alt+KeyQ',
    currentCombo: 'Alt+KeyQ',
  },

  // 5. Actions & Operations (繪圖操作與局部歷程)
  {
    id: 'action_undo',
    category: 'actions',
    name: '局部撤銷 (Scoped Undo)',
    description: '僅撤銷當前用戶在自身圖層的操作 (不影響其他畫友)',
    defaultCombo: 'Control+KeyZ',
    currentCombo: 'Control+KeyZ',
  },
  {
    id: 'action_redo',
    category: 'actions',
    name: '重做 (Redo)',
    description: '恢復剛撤銷的繪畫步驟',
    defaultCombo: 'Control+KeyY',
    currentCombo: 'Control+KeyY',
  },
  {
    id: 'action_clear_selection',
    category: 'actions',
    name: '取消選區 (Deselect)',
    description: '清除畫布上當前活動螞蟻線選區',
    defaultCombo: 'Control+KeyD',
    currentCombo: 'Control+KeyD',
  },
  {
    id: 'action_selection_invert',
    category: 'actions',
    name: '反選 (Invert Selection)',
    description: '改選取目前範圍以外的部分；沒有選取時為全選',
    defaultCombo: 'Control+Shift+KeyI',
    currentCombo: 'Control+Shift+KeyI',
  },
  {
    id: 'action_selection_copy',
    category: 'actions',
    name: '複製選取內容 (Copy)',
    description: '複製目前圖層在選取範圍內的像素',
    defaultCombo: 'Control+KeyC',
    currentCombo: 'Control+KeyC',
  },
  {
    id: 'action_copy_merged',
    category: 'actions',
    name: '合併拷貝 (Copy Merged)',
    description: '複製所有可見圖層合成後的畫面（有選取時只取選取範圍），同時放上帶透明的 PNG 供其他軟體貼上',
    defaultCombo: 'Control+Shift+KeyC',
    currentCombo: 'Control+Shift+KeyC',
  },
  {
    id: 'action_selection_cut',
    category: 'actions',
    name: '剪下選取內容 (Cut)',
    description: '複製並清除目前圖層在選取範圍內的像素',
    defaultCombo: 'Control+KeyX',
    currentCombo: 'Control+KeyX',
  },
  {
    id: 'action_selection_paste',
    category: 'actions',
    name: '貼上 (Paste)',
    description: '把複製的內容貼回原位置，可拖動調整後按 Enter 確定',
    defaultCombo: 'Control+KeyV',
    currentCombo: 'Control+KeyV',
  },
  {
    id: 'action_selection_delete',
    category: 'actions',
    name: '清除選取內容 (Clear)',
    description: '清除目前圖層在選取範圍內的像素',
    defaultCombo: 'Delete',
    currentCombo: 'Delete',
  },
  {
    id: 'action_toggle_quick_mask',
    category: 'actions',
    name: '快速遮色片模式 (Quick Mask)',
    description: '切換紅膜塗抹選取模式，以筆刷與橡皮擦塗抹後轉回選區',
    defaultCombo: 'KeyQ',
    currentCombo: 'KeyQ',
  },
  {
    id: 'action_brush_larger',
    category: 'actions',
    name: '增大筆刷尺寸 (下一級)',
    description: '依尺寸級距放大目前工具的筆刷直徑',
    defaultCombo: 'BracketRight',
    currentCombo: 'BracketRight',
  },
  {
    id: 'action_brush_smaller',
    category: 'actions',
    name: '縮小筆刷尺寸 (上一級)',
    description: '依尺寸級距縮小目前工具的筆刷直徑',
    defaultCombo: 'BracketLeft',
    currentCombo: 'BracketLeft',
  },

  // 6. Navigation & Floating Panels (視圖與導航)
  {
    id: 'action_toggle_tools',
    category: 'navigation',
    name: '切換工具箱面板',
    description: '快速隱藏或顯示左側工具箱',
    defaultCombo: 'Tab',
    currentCombo: 'Tab',
  },
  {
    id: 'action_reset_view',
    category: 'navigation',
    name: '重置視口 (100% 居中)',
    description: '將畫布縮放重設為 100% 並置中',
    defaultCombo: 'Digit0',
    currentCombo: 'Digit0',
  },
  {
    id: 'action_zoom_in',
    category: 'navigation',
    name: '放大畫布視口 (Zoom In)',
    description: '將畫布視角平滑放大',
    defaultCombo: 'Equal',
    currentCombo: 'Equal',
  },
  {
    id: 'action_zoom_out',
    category: 'navigation',
    name: '縮小畫布視口 (Zoom Out)',
    description: '將畫布視角平滑縮小',
    defaultCombo: 'Minus',
    currentCombo: 'Minus',
  },
  // Made for rotary / button controllers (TourBox): every step is one key press, repeats freely
  {
    id: 'action_view_rotate_left',
    category: 'navigation',
    name: '畫布向左旋轉 (Rotate View Left)',
    description: '畫面逆時針轉 15°（只轉你的視角，不改圖）；適合 TourBox 轉盤',
    defaultCombo: 'Shift+BracketLeft',
    currentCombo: 'Shift+BracketLeft',
  },
  {
    id: 'action_view_rotate_right',
    category: 'navigation',
    name: '畫布向右旋轉 (Rotate View Right)',
    description: '畫面順時針轉 15°；適合 TourBox 轉盤',
    defaultCombo: 'Shift+BracketRight',
    currentCombo: 'Shift+BracketRight',
  },
  {
    id: 'action_view_flip',
    category: 'navigation',
    name: '左右翻轉畫面 (Flip View)',
    description: '鏡像檢查構圖（只翻你的視角，不改圖）',
    defaultCombo: 'Shift+KeyF',
    currentCombo: 'Shift+KeyF',
  },
  {
    id: 'action_view_grayscale',
    category: 'navigation',
    name: '灰階檢視 (Grayscale View)',
    description: '一鍵切換黑白畫面檢查明暗關係（只改你的顯示，不改圖）',
    defaultCombo: 'Alt+KeyG',
    currentCombo: 'Alt+KeyG',
  },
  {
    id: 'action_view_grid',
    category: 'navigation',
    name: '顯示網格 (Show Grid)',
    description: '開關這張畫布的方格／六角網格（在尺規視窗設定）',
    defaultCombo: 'Control+Quote',
    currentCombo: 'Control+Quote',
  },
  {
    id: 'action_view_wrap_around',
    category: 'navigation',
    name: '四方連續平鋪 (Wrap-Around)',
    description: '切換 3×3 平鋪檢視與跨邊界無縫繪製',
    defaultCombo: 'Alt+KeyW',
    currentCombo: 'Alt+KeyW',
  },
  {
    id: 'action_brush_opacity_up',
    category: 'actions',
    name: '筆刷不透明度 +5% (Opacity Up)',
    description: '每按一次 +5%；適合 TourBox 旋鈕',
    defaultCombo: 'Shift+Equal',
    currentCombo: 'Shift+Equal',
  },
  {
    id: 'action_brush_opacity_down',
    category: 'actions',
    name: '筆刷不透明度 −5% (Opacity Down)',
    description: '每按一次 −5%；適合 TourBox 旋鈕',
    defaultCombo: 'Shift+Minus',
    currentCombo: 'Shift+Minus',
  },
  {
    id: 'action_brush_vary',
    category: 'actions',
    name: '筆刷隨機變化 (Vary Brush)',
    description: '在設定的範圍內隨機調整大小、角度、不透明度、流量與顏色；再按一次換一組',
    defaultCombo: 'Alt+KeyX',
    currentCombo: 'Alt+KeyX',
  },
  {
    id: 'action_brush_vary_revert',
    category: 'actions',
    name: '還原筆刷變化 (Revert Brush Variation)',
    description: '回到隨機變化前的筆刷與顏色',
    defaultCombo: 'Alt+Shift+KeyX',
    currentCombo: 'Alt+Shift+KeyX',
  },
  {
    id: 'action_anim_prev_frame',
    category: 'studio',
    name: '動畫：上一格 (Previous Frame)',
    description: '時間軸往前一格（只在你的畫面）',
    defaultCombo: 'Comma',
    currentCombo: 'Comma',
  },
  {
    id: 'action_anim_next_frame',
    category: 'studio',
    name: '動畫：下一格 (Next Frame)',
    description: '時間軸往後一格（只在你的畫面）',
    defaultCombo: 'Period',
    currentCombo: 'Period',
  },
  {
    id: 'action_anim_play',
    category: 'studio',
    name: '動畫：播放／暫停 (Play / Pause)',
    description: '播放或暫停動畫（只在你的畫面）',
    defaultCombo: 'Shift+Period',
    currentCombo: 'Shift+Period',
  },
  {
    id: 'action_anim_onion',
    category: 'studio',
    name: '動畫：洋蔥皮開關 (Onion Skin)',
    description: '顯示或隱藏前後格的洋蔥皮',
    defaultCombo: 'KeyO',
    currentCombo: 'KeyO',
  },
  {
    id: 'action_anim_add_cel',
    category: 'studio',
    name: '動畫：新增膠片 (Add Cel)',
    description: '在目前時間軸位置新增一張賽璐珞格',
    defaultCombo: 'Alt+KeyN',
    currentCombo: 'Alt+KeyN',
  },
  {
    id: 'action_anim_add_blank',
    category: 'studio',
    name: '動畫：新增空白格 (Blank Frame)',
    description: '在目前時間軸位置插入一個空白格',
    defaultCombo: 'Alt+KeyB',
    currentCombo: 'Alt+KeyB',
  },
  {
    id: 'action_anim_first_frame',
    category: 'studio',
    name: '動畫：跳至最前格 (First Frame)',
    description: '將播放頭移至第一格（或播放範圍起點）',
    defaultCombo: 'Shift+Comma',
    currentCombo: 'Shift+Comma',
  },
  {
    id: 'action_anim_last_frame',
    category: 'studio',
    name: '動畫：跳至最後格 (Last Frame)',
    description: '將播放頭移至最後一格（或播放範圍終點）',
    defaultCombo: 'Alt+Period',
    currentCombo: 'Alt+Period',
  },
  {
    id: 'action_anim_prev_keyframe',
    category: 'studio',
    name: '動畫：上一個關鍵影格 (Prev Keyframe)',
    description: '跳到目前格之前的上一個關鍵影格',
    defaultCombo: 'Alt+Comma',
    currentCombo: 'Alt+Comma',
  },
  {
    id: 'action_anim_next_keyframe',
    category: 'studio',
    name: '動畫：下一個關鍵影格 (Next Keyframe)',
    description: '跳到目前格之後的下一個關鍵影格',
    defaultCombo: 'Alt+Slash',
    currentCombo: 'Alt+Slash',
  },
  {
    id: 'action_anim_prev_drawing',
    category: 'studio',
    name: '動畫：上一張畫 (Prev Drawing)',
    description: '跳到目前軌道上一張畫開始的那一格',
    defaultCombo: '',
    currentCombo: '',
  },
  {
    id: 'action_anim_next_drawing',
    category: 'studio',
    name: '動畫：下一張畫 (Next Drawing)',
    description: '跳到目前軌道下一張畫開始的那一格',
    defaultCombo: '',
    currentCombo: '',
  },
  {
    id: 'action_anim_mark_key',
    category: 'studio',
    name: '動畫：標記／取消關鍵張 (Mark Key Drawing)',
    description: '把目前這張畫標成 ○ 關鍵張，再按一次取消',
    defaultCombo: '',
    currentCombo: '',
  },
  {
    id: 'action_anim_prev_key_drawing',
    category: 'studio',
    name: '動畫：上一張關鍵張 (Prev Key Drawing)',
    description: '只在標了 ○ 的關鍵張之間往前跳',
    defaultCombo: '',
    currentCombo: '',
  },
  {
    id: 'action_anim_next_key_drawing',
    category: 'studio',
    name: '動畫：下一張關鍵張 (Next Key Drawing)',
    description: '只在標了 ○ 的關鍵張之間往後跳',
    defaultCombo: '',
    currentCombo: '',
  },
  {
    id: 'action_shot_prev',
    category: 'studio',
    name: '鏡頭：上一個鏡頭 (Previous Shot)',
    description: '切到鏡頭列中的前一個鏡頭',
    defaultCombo: 'PageUp',
    currentCombo: 'PageUp',
  },
  {
    id: 'action_shot_next',
    category: 'studio',
    name: '鏡頭：下一個鏡頭 (Next Shot)',
    description: '切到鏡頭列中的下一個鏡頭',
    defaultCombo: 'PageDown',
    currentCombo: 'PageDown',
  },
  {
    id: 'action_anim_flip',
    category: 'studio',
    name: '動畫：手翻書（按住翻看） (Flipbook)',
    description: '按住時於前後數張之間來回翻看，放開回到原格',
    defaultCombo: 'Backquote',
    currentCombo: 'Backquote',
  },
  {
    id: 'action_anim_flip_scrub',
    category: 'studio',
    name: '動畫：高速翻頁（按住＋左右移動／滾輪） (Fast Flip)',
    description: '按住時左右移動滑鼠或轉滾輪，在前後 3 張原畫間翻看，放開回原格',
    defaultCombo: 'Shift+Backquote',
    currentCombo: 'Shift+Backquote',
  },
  {
    id: 'action_anim_toggle_pegs',
    category: 'studio',
    name: '動畫：套用／暫停離位 (Toggle Pegs)',
    description: '一鍵暫停或恢復全部洋蔥皮離位，數值保留',
    defaultCombo: 'Shift+KeyO',
    currentCombo: 'Shift+KeyO',
  },
  {
    id: 'action_anim_zoom_in',
    category: 'studio',
    name: '動畫：時間軸放大 (Timeline Zoom In)',
    description: '時間軸每一格變寬',
    defaultCombo: '',
    currentCombo: '',
  },
  {
    id: 'action_anim_zoom_out',
    category: 'studio',
    name: '動畫：時間軸縮小 (Timeline Zoom Out)',
    description: '時間軸每一格變窄',
    defaultCombo: '',
    currentCombo: '',
  },
  {
    id: 'action_anim_zoom_fit',
    category: 'studio',
    name: '動畫：時間軸顯示全部 (Timeline Fit)',
    description: '縮放到剛好看到整段動畫，有播放範圍時看那一段',
    defaultCombo: '',
    currentCombo: '',
  },

  // 7. Voice Chat (WebRTC 即時語音)
  {
    id: 'action_toggle_mic',
    category: 'voice',
    name: '語音麥克風靜音開關',
    description: '快速切換 WebRTC 即時通話靜音',
    defaultCombo: 'KeyM',
    currentCombo: 'KeyM',
  },
];

const STORAGE_KEY = 'atelier_custom_shortcuts';
// Former defaults that changed: a saved copy of one of these takes the new default instead
const RETIRED_DEFAULTS: Record<string, readonly string[]> = {
  action_layer_delete: ['Delete'],
  action_filter_free_transform: ['Control+KeyT', 'Control+Alt+KeyT'],
  tool_resize: ['KeyC'],
};

/** Keys a browser tab never receives (Chrome / Edge / Firefox act on them first); the desktop app gets them all */
const BROWSER_RESERVED = new Set([
  'Control+KeyT', 'Control+KeyN', 'Control+KeyW', 'Control+Shift+KeyT', 'Control+Shift+KeyN', 'Control+Shift+KeyW',
  'Control+Tab', 'Control+Shift+Tab', 'Control+PageUp', 'Control+PageDown', 'Control+Shift+PageUp', 'Control+Shift+PageDown',
  'Control+Shift+KeyI', 'Control+Shift+KeyJ', 'Control+Shift+KeyC', 'Control+Shift+Delete', 'F11', 'F12', 'Alt+F4',
]);
/** In a browser, actions whose desktop default the browser keeps get these instead (Photopea does the same: Ctrl+Alt+T) */
const BROWSER_DEFAULTS: Record<string, string> = {
  tool_transform: 'Control+Alt+KeyT',
  action_filter_mesh_warp: 'Control+Alt+Shift+KeyT',
  action_layer_new_raster: 'Control+Alt+Shift+KeyN',
  action_selection_invert: 'Control+Alt+KeyI',
  action_copy_merged: 'Control+Alt+Shift+KeyC',
};
const MODIFIER_CODES = new Set(['ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight']);
const inDesktopApp = () => typeof window !== 'undefined' && Boolean((window as { atelierDesktop?: { isElectron?: boolean } }).atelierDesktop?.isElectron);
/** The defaults where this runs: in a browser, none the browser keeps for itself */
const defaultShortcuts = (): ShortcutItem[] =>
  DEFAULT_SHORTCUTS.map((s) => {
    const combo = !inDesktopApp() && BROWSER_DEFAULTS[s.id] ? BROWSER_DEFAULTS[s.id] : s.defaultCombo;
    return { ...s, defaultCombo: combo, currentCombo: combo };
  });

export class ShortcutManager {
  private static instance: ShortcutManager | null = null;
  private shortcuts: ShortcutItem[] = [];
  private pluginShortcuts: ShortcutItem[] = [];
  private savedPluginCombos = new Map<string, string>();
  private lastPluginSync: { plugins: readonly InstalledPlugin[]; language?: Language } | null = null;
  private listeners = new Set<() => void>();

  private constructor() {
    this.load();
  }

  public static getInstance(): ShortcutManager {
    if (!ShortcutManager.instance) {
      ShortcutManager.instance = new ShortcutManager();
    }
    return ShortcutManager.instance;
  }

  public getShortcuts(): ShortcutItem[] {
    return [...this.shortcuts, ...this.pluginShortcuts];
  }

  public getPluginShortcuts(): ShortcutItem[] {
    return [...this.pluginShortcuts];
  }

  public getComboForAction(actionId: string): string {
    const item = this.shortcuts.find((s) => s.id === actionId) ?? this.pluginShortcuts.find((s) => s.id === actionId);
    return item ? item.currentCombo : '';
  }

  /**
   * Synchronizes dynamic plugin shortcuts from enabled plugins.
   * Anti-hijack rule: `suggestedShortcut` is only accepted when no user override exists AND it
   * neither hits a browser-reserved combo nor conflicts with any built-in or already-occupied binding;
   * otherwise it degrades cleanly to unbound ('').
   */
  public syncPluginShortcuts(plugins: readonly InstalledPlugin[], language?: Language): void {
    this.lastPluginSync = { plugins: [...plugins], language };
    const occupied = new Set<string>();
    for (const s of this.shortcuts) {
      if (s.currentCombo) occupied.add(s.currentCombo.toLowerCase());
    }

    type Candidate = {
      id: string;
      name: string;
      description: string;
      suggested: string;
    };
    const candidates: Candidate[] = [];
    for (const entry of plugins) {
      if (!entry.enabled) continue;
      const { manifest } = entry;
      const pluginName = resolvePluginName(manifest, language ?? 'en-US');
      if (manifest.apiVersion === 2 || manifest.apiVersion === 3) {
        if (manifest.permissions.includes('ui:panel')) {
          for (const panel of manifest.panels) {
            const title = resolvePluginText(panel.title, panel.i18nTitle, language ?? 'en-US');
            candidates.push({
              id: makePluginPanelShortcutId(manifest.id, panel.id),
              name: `${pluginName} · ${title}`,
              description: pluginName,
              suggested: '',
            });
          }
        }
        if (manifest.permissions.includes('commands')) {
          for (const cmd of manifest.commands) {
            const label = resolvePluginText(cmd.label, cmd.i18nLabel, language ?? 'en-US');
            candidates.push({
              id: makePluginCommandShortcutId(manifest.id, cmd.id),
              name: `${pluginName} · ${label}`,
              description: cmd.group ? `${pluginName} · ${cmd.group}` : pluginName,
              suggested: normalizeSuggestedShortcut(cmd.suggestedShortcut),
            });
          }
        }
        if (manifest.permissions.includes('tools') && manifest.tools?.length) {
          for (const tool of manifest.tools) {
            const label = resolvePluginText(tool.label, tool.i18nLabel, language ?? 'en-US');
            candidates.push({
              id: makePluginToolShortcutId(manifest.id, tool.id),
              name: `${pluginName} · ${label}`,
              description: pluginName,
              suggested: normalizeSuggestedShortcut(tool.suggestedShortcut),
            });
          }
        }
      } else {
        for (const cmd of manifest.commands) {
          candidates.push({
            id: makePluginCommandShortcutId(manifest.id, cmd.id),
            name: `${pluginName} · ${cmd.label}`,
            description: pluginName,
            suggested: '',
          });
        }
      }
    }

    // Reserve any user-saved plugin bindings first so suggested shortcuts from other plugins cannot collide with them
    for (const c of candidates) {
      if (this.savedPluginCombos.has(c.id)) {
        const saved = this.savedPluginCombos.get(c.id) ?? '';
        if (saved) occupied.add(saved.toLowerCase());
      }
    }

    const next: ShortcutItem[] = [];
    for (const c of candidates) {
      let safeDefault = '';
      if (c.suggested && !ShortcutManager.isBrowserReserved(c.suggested) && !occupied.has(c.suggested.toLowerCase())) {
        safeDefault = c.suggested;
      }
      let currentCombo: string;
      if (this.savedPluginCombos.has(c.id)) {
        currentCombo = this.savedPluginCombos.get(c.id) ?? '';
      } else {
        currentCombo = safeDefault;
        if (currentCombo) occupied.add(currentCombo.toLowerCase());
      }
      next.push({
        id: c.id,
        category: 'plugins',
        name: c.name,
        description: c.description,
        defaultCombo: safeDefault,
        currentCombo,
      });
    }

    this.pluginShortcuts = next;
    this.notify();
  }

  /** Finds the first bound plugin shortcut matching this KeyboardEvent (checked after built-in shortcuts). */
  public findPluginActionForEvent(ev: KeyboardEvent): ParsedPluginShortcutId | null {
    for (const item of this.pluginShortcuts) {
      if (item.currentCombo && this.matchesEvent(item.currentCombo, ev)) {
        return parsePluginShortcutId(item.id);
      }
    }
    return null;
  }

  public getDisplayLabel(combo: string): string {
    if (!combo) return '';
    return combo
      .replace(/^Control$/, 'Ctrl')
      .replace(/^Meta$/, 'Cmd')
      .replace('Control+', 'Ctrl+')
      .replace('Meta+', 'Cmd+')
      .replace('Shift+', 'Shift+')
      .replace('Alt+', 'Alt+')
      .replace('Key', '')
      .replace('Digit', '')
      .replace('BracketRight', ']')
      .replace('BracketLeft', '[')
      .replace('Minus', '-')
      .replace('Equal', '=')
      .replace('Comma', ',')
      .replace('Period', '.')
      .replace('Slash', '/')
      .replace('Backslash', '\\')
      .replace('Semicolon', ';')
      .replace('Quote', "'")
      .replace('Backquote', '`');
  }

  public setShortcut(actionId: string, newCombo: string) {
    const builtin = this.shortcuts.find((s) => s.id === actionId);
    if (builtin) {
      builtin.currentCombo = newCombo;
      this.save();
      this.notify();
      return;
    }
    const pluginItem = this.pluginShortcuts.find((s) => s.id === actionId);
    if (pluginItem) {
      pluginItem.currentCombo = newCombo;
      this.savedPluginCombos.set(actionId, newCombo);
      this.save();
      this.notify();
    }
  }

  /**
   * Sets several shortcuts at once (a preset such as the frame-animation keys). Any other action that used one
   * of the new keys loses it, so no key ends up doing two things. Returns the actions that were unbound.
   */
  public applyPreset(preset: Readonly<Record<string, string>>): string[] {
    const wanted = new Map(Object.entries(preset).filter(([id]) => this.shortcuts.some((s) => s.id === id)));
    const taken = new Set([...wanted.values()].filter(Boolean).map((c) => c.toLowerCase()));
    const unbound: string[] = [];
    for (const item of this.shortcuts) {
      const next = wanted.get(item.id);
      if (next !== undefined) item.currentCombo = next;
      else if (item.currentCombo && taken.has(item.currentCombo.toLowerCase())) {
        item.currentCombo = '';
        unbound.push(item.id);
      }
    }
    for (const item of this.pluginShortcuts) {
      if (item.currentCombo && taken.has(item.currentCombo.toLowerCase())) {
        item.currentCombo = '';
        this.savedPluginCombos.set(item.id, '');
        unbound.push(item.id);
      }
    }
    this.save();
    this.notify();
    return unbound;
  }

  public resetToDefaults() {
    this.shortcuts = defaultShortcuts();
    this.savedPluginCombos.clear();
    if (this.lastPluginSync) {
      this.syncPluginShortcuts(this.lastPluginSync.plugins, this.lastPluginSync.language);
    }
    this.save();
    this.notify();
  }

  public subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private notify() {
    for (const cb of this.listeners) {
      cb();
    }
  }

  private save() {
    if (typeof localStorage === 'undefined') return;
    try {
      const data: Array<{ id: string; currentCombo: string }> = [
        ...this.shortcuts.map(({ id, currentCombo }) => ({ id, currentCombo })),
        ...Array.from(this.savedPluginCombos.entries()).map(([id, currentCombo]) => ({ id, currentCombo })),
      ];
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch (err) {
      console.warn('Failed to save shortcuts to localStorage:', err);
    }
  }

  private load() {
    this.shortcuts = defaultShortcuts();
    this.savedPluginCombos.clear();
    if (typeof localStorage === 'undefined') return;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const saved: Array<{ id: string; currentCombo: string }> = JSON.parse(raw);
        const wrap = this.shortcuts.find((s) => s.id === 'action_view_wrap_around')!;
        let wrapConfigured = false;
        for (const item of saved) {
          if (typeof item?.id !== 'string' || typeof item.currentCombo !== 'string') continue;
          if (item.id.startsWith('plugin:')) {
            this.savedPluginCombos.set(item.id, item.currentCombo);
            continue;
          }
          const match = this.shortcuts.find((s) => s.id === item.id);
          if (!match) continue;
          // save() also stores untouched defaults: a retired default is not a user choice
          if (RETIRED_DEFAULTS[item.id]?.includes(item.currentCombo)) continue;
          // Nor is a key the browser keeps, where this action has a browser default
          if (BROWSER_DEFAULTS[item.id] && ShortcutManager.isBrowserReserved(item.currentCombo)) continue;
          if (match === wrap) wrapConfigured = true;
          if (item.currentCombo || match === wrap) {
            match.currentCombo = item.currentCombo;
          }
        }
        // An existing custom binding takes precedence when the Wrap-Around action is first added.
        if (!wrapConfigured && (this.shortcuts.some((s) => s !== wrap && s.currentCombo === wrap.currentCombo) ||
          [...this.savedPluginCombos.values()].includes(wrap.currentCombo))) wrap.currentCombo = '';
        // Turning pages got its keys later too: a key already given to something else stays there
        for (const s of this.shortcuts) {
          if ((s.id === 'action_shot_prev' || s.id === 'action_shot_next') && (this.shortcuts.some((o) => o !== s && o.currentCombo === s.currentCombo) ||
            [...this.savedPluginCombos.values()].includes(s.currentCombo))) s.currentCombo = '';
        }
      }
    } catch (err) {
      console.warn('Failed to load shortcuts from localStorage:', err);
    }
  }

  /**
   * Normalize a native KeyboardEvent into a combo string, e.g. "Control+KeyZ" or "KeyB"
   */
  public static eventToCombo(ev: KeyboardEvent): string {
    const parts: string[] = [];
    if (ev.ctrlKey) parts.push('Control');
    if (ev.metaKey) parts.push('Meta');
    if (ev.altKey) parts.push('Alt');
    if (ev.shiftKey) parts.push('Shift');

    // Filter out modifier keys themselves as the main code
    if (!ShortcutManager.isModifierCode(ev.code) && ev.code) {
      parts.push(ev.code);
    }

    return parts.join('+');
  }

  /** Shift, Ctrl, Alt or ⌘ on its own (a combo is still being pressed) */
  public static isModifierCode(code: string): boolean {
    return MODIFIER_CODES.has(code);
  }

  /** A key a browser tab never receives (always false in the desktop app) */
  public static isBrowserReserved(combo: string): boolean {
    return !inDesktopApp() && BROWSER_RESERVED.has(combo);
  }

  /**
   * Matches an event against a combo string
   */
  public matchesEvent(combo: string, ev: KeyboardEvent): boolean {
    if (!combo) return false;
    const evCombo = ShortcutManager.eventToCombo(ev);
    return combo.toLowerCase() === evCombo.toLowerCase();
  }
}

/**
 * Frame-animation keys: D pencil, B brush, F2 bucket, F4 eraser, F / G previous /
 * next drawing, Q / R previous / next key drawing, K mark a key drawing. Space stays the hand tool.
 */
export const ANIMATION_SHORTCUT_PRESET: Readonly<Record<string, string>> = {
  tool_pencil: 'KeyD',
  tool_brush: 'KeyB',
  tool_bucket: 'F2',
  tool_eraser: 'F4',
  action_anim_prev_drawing: 'KeyF',
  action_anim_next_drawing: 'KeyG',
  action_anim_prev_key_drawing: 'KeyQ',
  action_anim_next_key_drawing: 'KeyR',
  action_anim_mark_key: 'KeyK',
  action_shot_prev: 'PageUp',
  action_shot_next: 'PageDown',
};
