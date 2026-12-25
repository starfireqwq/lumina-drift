import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  dockActions,
  getDockLayout,
  loadDockLayout,
} from '../src/components/workspace/dockStore.ts';
import { zhTW } from '../src/locales/zh-TW.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(__dirname, '..');

test('預設工作站版面符合圖 5 配置（左欄工具/色彩/色票、內側直立滑桿、右欄導航/圖層）', () => {
  const layout = loadDockLayout({ getItem: () => null });
  assert.equal(layout.railSide, 'left');
  assert.deepEqual(layout.slidersDock, { edge: 'left', slot: 'inner' });

  const leftVisible = layout.order.filter((id) => layout.panels[id]?.visible && layout.panels[id]?.place === 'left');
  assert.deepEqual(leftVisible, ['brushToolset', 'toolProps', 'color', 'swatches', 'colorHistory']);

  const rightVisible = layout.order.filter((id) => layout.panels[id]?.visible && layout.panels[id]?.place === 'right');
  assert.deepEqual(rightVisible, ['navigator', 'info', 'layers', 'layerProps']);

  // 各組預設分頁：輔助工具集、常用色票組、導航器、圖層
  assert.equal(layout.panels.brushToolset.group, layout.panels.toolProps.group);
  assert.equal(layout.panels.swatches.group, layout.panels.colorHistory.group);
  assert.equal(layout.panels.navigator.group, layout.panels.info.group);
  assert.equal(layout.panels.layers.group, layout.panels.layerProps.group);

  // 既有使用者已自訂外層滑桿時不可強制覆蓋
  const custom = loadDockLayout({
    getItem: () => JSON.stringify({ ...layout, slidersDock: { edge: 'left', slot: 'outer' } }),
  });
  assert.deepEqual(custom.slidersDock, { edge: 'left', slot: 'outer' });

  dockActions.reset();
  assert.deepEqual(getDockLayout().slidersDock, { edge: 'left', slot: 'inner' });
});

test('四語系底部檢視列文案精簡且零他廠軟體名稱', () => {
  assert.equal(zhTW.canvas.flipViewButton, '翻轉');
  assert.equal(zhTW.canvas.grayscaleViewButton, '灰階');
  assert.equal(zhTW.tools.ruler, '尺規');
  assert.equal(zhTW.canvas.referenceShort, '參考圖');

  assert.equal(zhCN.canvas.flipViewButton, '翻转');
  assert.equal(zhCN.canvas.grayscaleViewButton, '灰度');
  assert.equal(zhCN.tools.ruler, '尺规');
  assert.equal(zhCN.canvas.referenceShort, '参考图');

  assert.equal(enUS.canvas.flipViewButton, 'Flip');
  assert.equal(enUS.canvas.grayscaleViewButton, 'Gray');
  assert.equal(enUS.tools.ruler, 'Ruler');
  assert.equal(enUS.canvas.referenceShort, 'Ref');

  assert.equal(jaJP.canvas.flipViewButton, '反転');
  assert.equal(jaJP.canvas.grayscaleViewButton, 'グレー');
  assert.equal(jaJP.tools.ruler, '定規');
  assert.equal(jaJP.canvas.referenceShort, '参考');

  const forbidden = /Clip\s*Studio|\bCSP\b|Photoshop|Procreate|Krita|MediBang|ibisPaint/i;
  for (const [lang, dict] of [
    ['zh-TW', zhTW],
    ['zh-CN', zhCN],
    ['en-US', enUS],
    ['ja-JP', jaJP],
  ] as const) {
    for (const val of [
      dict.canvas.flipViewButton,
      dict.canvas.grayscaleViewButton,
      dict.tools.ruler,
      dict.canvas.referenceShort,
    ]) {
      assert.ok(!forbidden.test(val), `${lang} 含禁用名稱：${val}`);
    }
  }
});

test('畫廊縮圖防舊版 localStorage 覆蓋與正方形高畫質設定檢查', () => {
  const appSrc = fs.readFileSync(path.join(clientRoot, 'src/App.tsx'), 'utf8');
  assert.match(appSrc, /OfflineSessionStore\.isOfflineCanvas\(id\)/, 'loadThumbs 必須過濾離線畫布舊縮圖');

  const gwSrc = fs.readFileSync(path.join(clientRoot, 'src/components/ConnectionGateway.tsx'), 'utf8');
  assert.doesNotMatch(
    gwSrc,
    /if \(thumbnails\?\.\[canvas\.id\]\) OfflineSessionStore\.saveThumbnail/,
    'ConnectionGateway 不可用舊 thumbnails prop 覆寫 IndexedDB 新縮圖'
  );
  assert.match(gwSrc, /thumbnails=\{\{ \.\.\.\(thumbnails \?\? \{\}\), \.\.\.offlineThumbnails \}\}/, '首頁畫廊必須優先採用 offlineThumbnails');

  const gallerySrc = fs.readFileSync(path.join(clientRoot, 'src/components/GalleryStacksSection.tsx'), 'utf8');
  assert.match(gallerySrc, /aspect-square/, '畫廊縮圖卡片必須為正方形');
  assert.match(gallerySrc, /object-contain/, '畫廊縮圖必須完整顯示不裁切極端尺寸');

  const storeSrc = fs.readFileSync(path.join(clientRoot, 'src/services/offlineStore.ts'), 'utf8');
  assert.match(storeSrc, /CANVAS_THUMBNAIL_MAX_SIDE = 480/, '離線縮圖解析度須提升至 480px');
  assert.match(storeSrc, /pendingThumbWork/, 'flushPendingWrites 須等待背景縮圖壓縮落地');
});
