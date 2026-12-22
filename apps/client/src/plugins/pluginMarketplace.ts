/**
 * v1.9.0 M4b — Built-in Plugin Marketplace (內建插件市集)
 *
 * Features:
 * - Static JSON index loader with offline cache fallback (localStorage)
 * - Strict HTTPS enforcement for remote indexes and packages (localhost allowed for dev/tests)
 * - Mandatory SHA-256 integrity verification before presenting permission consent preview
 * - Custom community index URL management
 * - SemVer version comparison (install / update available / installed)
 * - Strict integration with existing Plugin v2 / v3 sandbox & permission parser (`parsePlugin`)
 */
import { MAX_PLUGIN_BYTES, parsePlugin, type PluginManifest } from './pluginApi';
import {
  MAX_ASSET_PACK_BYTES,
  parseAssetPack,
  type CommunityAssetPackManifest,
} from './assetPackStore';

export type MarketplaceCategory = 'all' | 'filter' | 'shader' | 'asset-pack' | 'tool' | 'workflow' | 'color' | 'bridge';

export interface MarketplaceAssetSummary {
  brushes: number;
  palettes: number;
  gradients: number;
  paperTextures: number;
}

export interface MarketplaceEntry {
  id: string;
  name: string;
  i18nName?: Record<string, string>;
  description: string;
  i18nDescription?: Record<string, string>;
  author: string;
  version: string;
  apiVersion: 1 | 2 | 3;
  category: Exclude<MarketplaceCategory, 'all'>;
  /** Entry package type: executable plugin (default) or curated Community Asset Pack */
  entryKind?: 'plugin' | 'asset-pack';
  /** True when this plugin ships pure GPU GLSL fragment shader filters */
  isGlslShader?: boolean;
  /** Summary counts for asset packs */
  assetSummary?: MarketplaceAssetSummary;
  permissions: string[];
  tags: string[];
  updatedAt: string;
  /** Either an HTTPS URL to a `.lumina-plugin` JSON package, or omitted when `inlinePackageJson` is bundled */
  packageUrl?: string;
  /** Optional bundled JSON payload for official offline-ready catalog items */
  inlinePackageJson?: string;
  /** Required 64-char hex SHA-256 digest of the UTF-8 package JSON bytes */
  sha256: string;
  /** Source identifier ('official' or community index URL) */
  source: string;
}

export interface MarketplaceIndexDocument {
  schemaVersion: number;
  name?: string;
  updatedAt?: string;
  items: Omit<MarketplaceEntry, 'source'>[];
}

export interface CommunityIndexSource {
  url: string;
  label: string;
  enabled: boolean;
  addedAt: number;
}

export interface MarketplaceLoadResult {
  items: MarketplaceEntry[];
  fromCache: boolean;
  errors: string[];
  syncedAt: number | null;
}

const COMMUNITY_SOURCES_KEY = 'lumina_marketplace_sources_v1';
const CACHE_KEY = 'lumina_marketplace_cache_v1';

/** Pure UTF-8 SHA-256 hex digest using Web Crypto (works in Electron, Browser, and Node 20+). */
export async function computeSha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto SHA-256 is unavailable in this environment.');
  }
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const digest = await subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** Strict URL policy: only HTTPS URLs (plus localhost/127.0.0.1 for local dev & automated checks). */
export function validateMarketplaceUrl(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid URL format.');
  }
  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    throw new Error('Only HTTPS URLs are allowed for plugin marketplace indexes and packages.');
  }
  return parsed.toString();
}

/** Compare two semantic versions (`a` vs `b`): returns 1 if a > b, -1 if a < b, 0 if equal. */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const parse = (v: string) =>
    v
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

// ---------------- Built-in Offline-Ready Curated Catalog ----------------

const BUNDLED_MANIFESTS: ReadonlyArray<{
  category: Exclude<MarketplaceCategory, 'all'>;
  tags: string[];
  updatedAt: string;
  i18nName: Record<string, string>;
  i18nDescription: Record<string, string>;
  manifest: PluginManifest;
}> = [
  {
    category: 'filter',
    tags: ['vintage', 'film', 'color'],
    updatedAt: '2026-12-15',
    i18nName: {
      'zh-TW': '底片色調濾鏡組',
      'zh-CN': '胶片色调滤镜组',
      'en-US': 'Vintage Film Tone',
      'ja-JP': 'フィルム調フィルター',
    },
    i18nDescription: {
      'zh-TW': '為畫面套用電影感暖調底片對比與柔和微光暈。',
      'zh-CN': '为画面套用电影感暖调胶片对比与柔和微光晕。',
      'en-US': 'Adds warm cinematic film contrast and subtle halation look.',
      'ja-JP': '温かみのある映画風フィルムコントラストを適用します。',
    },
    manifest: {
      id: 'lumina-vintage-film-pack',
      name: 'Vintage Film Tone',
      version: '1.1.0',
      apiVersion: 2,
      author: 'Lumina Community',
      description: 'Adds warm cinematic film contrast and subtle halation look.',
      permissions: ['filters', 'pixels:read', 'pixels:write'],
      commands: [],
      filters: [
        {
          id: 'warm-film',
          label: 'Warm Film',
          i18nLabel: { 'zh-TW': '暖調底片', 'zh-CN': '暖调胶片', 'en-US': 'Warm Film', 'ja-JP': 'ウォームフィルム' },
          group: 'color',
          tilePadding: 0,
          params: [
            { key: 'warmth', label: 'Warmth', kind: 'range', min: 0, max: 100, initial: 42 },
            { key: 'fade', label: 'Shadow Lift', kind: 'range', min: 0, max: 60, initial: 16 },
          ],
        },
      ],
      panels: [],
      tools: [],
      script: `
        const warmth = (params.warmth ?? 42) / 100;
        const fade = (params.fade ?? 16) * 0.65;
        for (let i = 0; i < pixels.length; i += 4) {
          if (!pixels[i + 3]) continue;
          pixels[i] = Math.min(255, Math.round(pixels[i] * (1 + warmth * 0.14) + fade));
          pixels[i + 1] = Math.min(255, Math.round(pixels[i + 1] * (1 + warmth * 0.04) + fade * 0.85));
          pixels[i + 2] = Math.min(255, Math.round(pixels[i + 2] * (1 - warmth * 0.12) + fade * 1.1));
        }
      `,
    },
  },
  {
    category: 'color',
    tags: ['palette', 'harmony', 'swatch'],
    updatedAt: '2026-12-16',
    i18nName: {
      'zh-TW': '和諧配色盤助手',
      'zh-CN': '和谐配色盘助手',
      'en-US': 'Harmony Palette Helper',
      'ja-JP': '配色ハーモニー補助',
    },
    i18nDescription: {
      'zh-TW': '快速在側邊面板產生互補色、分裂互補與三角和諧配色建議。',
      'zh-CN': '快速在侧边面板生成互补色、分裂互补与三角和谐配色建议。',
      'en-US': 'Quickly generates split-complementary and triadic swatch notes in a side panel.',
      'ja-JP': '補色・スプリット補色・トライアド配色をパネルで提案します。',
    },
    manifest: {
      id: 'lumina-color-harmony-lab',
      name: 'Harmony Palette Helper',
      version: '1.0.2',
      apiVersion: 2,
      author: 'Lumina Community',
      description: 'Quickly generates split-complementary and triadic swatch notes in a side panel.',
      permissions: ['commands'],
      commands: [
        {
          id: 'open-harmony-tip',
          label: 'Suggest Harmony Tip',
          i18nLabel: { 'zh-TW': '顯示配色建議', 'zh-CN': '显示配色建议', 'en-US': 'Suggest Harmony Tip', 'ja-JP': '配色ヒントを表示' },
        },
      ],
      filters: [],
      panels: [],
      tools: [],
      script: `
        if (commandId === 'open-harmony-tip') {
          api.notify('60-30-10 rule: 60% dominant muted tone, 30% secondary support, 10% vivid accent.');
        }
      `,
    },
  },
  {
    category: 'workflow',
    tags: ['composition', 'rule-of-thirds', 'layout'],
    updatedAt: '2026-12-18',
    i18nName: {
      'zh-TW': '完稿構圖檢核助手',
      'zh-CN': '完稿构图检核助手',
      'en-US': 'Composition Quick Check',
      'ja-JP': '仕上げ構図チェック',
    },
    i18nDescription: {
      'zh-TW': '在完稿匯出前快速提醒剪影明度對比、焦點引導與留白檢核。',
      'zh-CN': '在完稿导出前快速提醒剪影明度对比、焦点引导与留白检核。',
      'en-US': 'Runs value silhouette & contrast balance reminders before final export.',
      'ja-JP': '書き出し前に明度シルエットと視線誘導を素早く確認します。',
    },
    manifest: {
      id: 'lumina-composition-checklist',
      name: 'Composition Quick Check',
      version: '1.2.0',
      apiVersion: 2,
      author: 'Lumina Studio Tools',
      description: 'Runs value silhouette & contrast balance reminders before final export.',
      permissions: ['layers:read', 'commands'],
      commands: [
        {
          id: 'run-checklist',
          label: 'Run Composition Check',
          i18nLabel: { 'zh-TW': '執行構圖檢核', 'zh-CN': '执行构图检核', 'en-US': 'Run Composition Check', 'ja-JP': '構図チェック実行' },
        },
      ],
      filters: [],
      panels: [],
      tools: [],
      script: `
        if (commandId === 'run-checklist') {
          api.notify('Check: 1) Flip horizontally  2) Grayscale value separation  3) Focal contrast clarity.');
        }
      `,
    },
  },
  {
    category: 'shader',
    tags: ['glsl', 'gpu', 'chromatic', 'retro'],
    updatedAt: '2026-12-21',
    i18nName: {
      'zh-TW': 'GLSL 光學色散脈衝濾鏡',
      'zh-CN': 'GLSL 光学色散脉冲滤镜',
      'en-US': 'GLSL Optical Chromatic Pulse',
      'ja-JP': 'GLSL 光学色収差パルス',
    },
    i18nDescription: {
      'zh-TW': '純 GLSL Fragment Shader 即時 GPU 特效：放射狀鏡頭色散與柔光邊暈，免寫腳本即可調參。',
      'zh-CN': '纯 GLSL Fragment Shader 实时 GPU 特效：放射状镜头色散与柔光边晕，免写脚本即可调参。',
      'en-US': 'Pure sandboxed GLSL fragment shader GPU filter for radial lens chromatic dispersion and edge glow.',
      'ja-JP': '純粋な GLSL フラグメントシェーダーによる放射状色収差・ビネット効果（GPU 高速処理）。',
    },
    manifest: {
      id: 'glsl-chromatic-pulse',
      name: 'GLSL Optical Chromatic Pulse',
      version: '1.0.0',
      apiVersion: 2,
      author: 'Lumina Shader Lab',
      description: 'Pure GLSL fragment shader GPU filter with radial RGB dispersion and tint.',
      permissions: ['filters'],
      commands: [],
      panels: [],
      tools: [],
      filters: [
        {
          id: 'chromatic-pulse',
          label: 'Optical Chromatic Pulse (GLSL)',
          i18nLabel: {
            'zh-TW': '光學色散脈衝 (GLSL)',
            'zh-CN': '光学色散脉冲 (GLSL)',
            'en-US': 'Optical Chromatic Pulse (GLSL)',
            'ja-JP': '光学色収差パルス (GLSL)',
          },
          group: 'effect',
          tilePadding: 48,
          engine: 'glsl',
          params: [
            {
              key: 'strength',
              kind: 'range',
              label: 'Dispersion',
              i18nLabel: { 'zh-TW': '色散強度', 'zh-CN': '色散强度', 'en-US': 'Dispersion', 'ja-JP': '色収差強度' },
              initial: 6,
              min: 0,
              max: 32,
              step: 0.5,
              unit: 'px',
            },
            {
              key: 'vignette',
              kind: 'range',
              label: 'Vignette',
              i18nLabel: { 'zh-TW': '邊緣暗角', 'zh-CN': '边缘暗角', 'en-US': 'Vignette', 'ja-JP': 'ビネット' },
              initial: 0.25,
              min: 0,
              max: 1,
              step: 0.05,
            },
            {
              key: 'tint',
              kind: 'color',
              label: 'Edge Tint',
              i18nLabel: { 'zh-TW': '邊暈色調', 'zh-CN': '边晕色调', 'en-US': 'Edge Tint', 'ja-JP': 'エッジ色調' },
              initial: '#ffffff',
            },
          ],
          fragmentShader: `
vec4 luminaFilter(vec2 uv, vec4 color) {
  vec2 delta = uv - vec2(0.5);
  float dist = length(delta);
  vec2 dir = dist > 0.0001 ? delta / dist : vec2(0.0);
  vec2 shift = dir * u_strength * dist * u_texelSize * 2.0;
  float r = texture2D(u_image, clamp(uv + shift, 0.0, 1.0)).r;
  float g = color.g;
  float b = texture2D(u_image, clamp(uv - shift, 0.0, 1.0)).b;
  float vig = 1.0 - u_vignette * smoothstep(0.25, 0.85, dist);
  vec3 rgb = vec3(r, g, b) * mix(vec3(1.0), u_tint.rgb, 0.35 * dist) * vig;
  return vec4(rgb, color.a);
}`,
        },
      ],
      script: '',
    },
  },
  {
    category: 'shader',
    tags: ['glsl', 'gpu', 'comic', 'halftone'],
    updatedAt: '2026-12-21',
    i18nName: {
      'zh-TW': 'GLSL 漫畫網點半調濾鏡',
      'zh-CN': 'GLSL 漫画网点半调滤镜',
      'en-US': 'GLSL Comic Halftone Screen',
      'ja-JP': 'GLSL コミック網点スクリーン',
    },
    i18nDescription: {
      'zh-TW': '即時 GPU 片段著色器漫畫網點化效果，可自由調整網點間距、傾角與油墨色。',
      'zh-CN': '实时 GPU 片段着色器漫画网点化效果，可自由调整网点间距、倾角与油墨色。',
      'en-US': 'Real-time GPU fragment shader comic halftone screen with dot pitch, rotation, and ink color controls.',
      'ja-JP': 'ドット間隔・角度・インク色をリアルタイム調整できる GPU コミック網点シェーダー。',
    },
    manifest: {
      id: 'glsl-comic-halftone',
      name: 'GLSL Comic Halftone Screen',
      version: '1.0.0',
      apiVersion: 2,
      author: 'Lumina Shader Lab',
      description: 'Real-time GPU fragment shader halftone dot screen.',
      permissions: ['filters'],
      commands: [],
      panels: [],
      tools: [],
      filters: [
        {
          id: 'comic-halftone',
          label: 'Comic Halftone (GLSL)',
          i18nLabel: {
            'zh-TW': '漫畫半調網點 (GLSL)',
            'zh-CN': '漫画半调网点 (GLSL)',
            'en-US': 'Comic Halftone (GLSL)',
            'ja-JP': 'コミック網点 (GLSL)',
          },
          group: 'effect',
          tilePadding: 0,
          engine: 'glsl',
          params: [
            {
              key: 'cellSize',
              kind: 'range',
              label: 'Dot Size',
              i18nLabel: { 'zh-TW': '網點間距', 'zh-CN': '网点间距', 'en-US': 'Dot Size', 'ja-JP': 'ドット間隔' },
              initial: 8,
              min: 3,
              max: 32,
              step: 1,
              unit: 'px',
            },
            {
              key: 'angle',
              kind: 'range',
              label: 'Screen Angle',
              i18nLabel: { 'zh-TW': '網屏角度', 'zh-CN': '网屏角度', 'en-US': 'Screen Angle', 'ja-JP': 'スクリーン角度' },
              initial: 45,
              min: 0,
              max: 90,
              step: 1,
              unit: '°',
            },
            {
              key: 'ink',
              kind: 'color',
              label: 'Ink Color',
              i18nLabel: { 'zh-TW': '網點油墨色', 'zh-CN': '网点油墨色', 'en-US': 'Ink Color', 'ja-JP': 'インク色' },
              initial: '#111827',
            },
          ],
          fragmentShader: `
vec4 luminaFilter(vec2 uv, vec4 color) {
  float rad = radians(u_angle);
  mat2 rot = mat2(cos(rad), -sin(rad), sin(rad), cos(rad));
  vec2 px = rot * (uv * u_resolution);
  vec2 cell = fract(px / max(2.0, u_cellSize)) - 0.5;
  float luma = dot(color.rgb, vec3(0.299, 0.587, 0.114));
  float radius = (1.0 - luma) * 0.62;
  float dotMask = smoothstep(radius + 0.05, radius - 0.05, length(cell));
  vec3 mixed = mix(vec3(1.0), u_ink.rgb, dotMask);
  return vec4(mix(color.rgb, mixed, 0.88), color.a);
}`,
        },
      ],
      script: '',
    },
  },
];

const BUNDLED_ASSET_PACKS: ReadonlyArray<{
  updatedAt: string;
  pack: CommunityAssetPackManifest;
}> = [
  {
    updatedAt: '2026-12-21',
    pack: {
      format: 'lumina-asset-pack',
      schemaVersion: 1,
      id: 'pack-cel-comic-kit',
      name: 'Cel Comic Studio Pack',
      i18nName: {
        'zh-TW': '日系賽璐璐漫畫資源包',
        'zh-CN': '日系赛璐璐漫画资源包',
        'en-US': 'Cel Comic Studio Pack',
        'ja-JP': 'セルコミック総合パック',
      },
      description: 'Complete anime cel-shading bundle: crisp inking & cel fill brushes, 8-color key palette, 2 cel lighting gradients, and seamless halftone paper grain.',
      i18nDescription: {
        'zh-TW': '一次安裝動畫賽璐璐全套：銳利勾線與平塗筆刷、8 色角色主調色盤、2 組賽璐璐光影漸層與無縫漫畫紙紋。',
        'zh-CN': '一次安装动画赛璐璐全套：锐利勾线与平涂笔刷、8 色角色主调色盘、2 组赛璐璐光影渐变与无缝漫画纸纹。',
        'en-US': 'Complete anime cel-shading bundle: crisp inking & cel fill brushes, 8-color key palette, 2 lighting gradients, and seamless paper grain.',
        'ja-JP': 'シャープな主線・ベタ塗りブラシ、8色カラーパレット、2種のセル光影グラデーション、シームレス紙質を一括導入。',
      },
      author: 'Lumina Community Curated',
      version: '1.0.0',
      tags: ['comic', 'cel', 'brushes', 'palette', 'gradient', 'paper'],
      brushes: [
        {
          id: 'cel-ink-liner',
          name: '賽璐璐銳利勾線筆',
          category: '日系賽璐璐資源包',
          size: 7,
          opacity: 1,
          hardness: 0.96,
          spacing: 0.06,
          smoothing: 0.45,
          pressureSize: true,
          pressureOpacity: false,
        },
        {
          id: 'cel-soft-shadow',
          name: '賽璐璐柔邊陰影刷',
          category: '日系賽璐璐資源包',
          size: 46,
          opacity: 0.72,
          hardness: 0.35,
          spacing: 0.1,
          smoothing: 0.25,
          pressureSize: true,
          pressureOpacity: true,
        },
      ],
      palettes: [
        {
          id: 'cel-hero-palette',
          name: '賽璐璐角色主調色盤',
          colors: [
            { hex: '#1e1b2e', name: 'Deep Ink' },
            { hex: '#fff2e8', name: 'Skin Light' },
            { hex: '#f4bfa8', name: 'Skin Shadow' },
            { hex: '#ff5d73', name: 'Accent Coral' },
            { hex: '#38bdf8', name: 'Sky Cyan' },
            { hex: '#6366f1', name: 'Cobalt' },
            { hex: '#facc15', name: 'Highlight Gold' },
            { hex: '#94a3b8', name: 'Cool Rim' },
          ],
        },
      ],
      gradients: [
        {
          id: 'cel-sunset-rim',
          name: '黃昏賽璐璐逆光',
          stops: [
            { offset: 0, color: '#24143a' },
            { offset: 0.48, color: '#c04870' },
            { offset: 0.82, color: '#ff9666' },
            { offset: 1, color: '#fff2c2' },
          ],
        },
        {
          id: 'cel-sky-cool',
          name: '晴空冷調陰影',
          stops: [
            { offset: 0, color: '#1b274b' },
            { offset: 0.55, color: '#4674c4' },
            { offset: 1, color: '#d8f4ff' },
          ],
        },
      ],
      paperTextures: [
        {
          id: 'comic-fine-paper',
          name: '細緻漫畫原稿紙紋',
          kind: 'sketch',
          strength: 0.24,
          scale: 1.0,
          blendMode: 'multiply',
        },
      ],
    },
  },
  {
    updatedAt: '2026-12-21',
    pack: {
      format: 'lumina-asset-pack',
      schemaVersion: 1,
      id: 'pack-watercolor-storybook',
      name: 'Storybook Watercolor Bundle',
      i18nName: {
        'zh-TW': '繪本水彩綜合資源包',
        'zh-CN': '绘本水彩综合资源包',
        'en-US': 'Storybook Watercolor Bundle',
        'ja-JP': '絵本水彩総合パック',
      },
      description: 'Traditional storybook illustration kit: textured wash & dry-edge brushes, warm botanical swatches, 2 wash gradients, and cold-press watercolor paper.',
      i18nDescription: {
        'zh-TW': '溫潤繪本插畫一次到位：水彩暈染與枯筆紋理刷、8 色植物系色票、2 組水彩漸層與冷壓水彩紙紋。',
        'zh-CN': '温润绘本插画一次到位：水彩晕染与枯笔纹理刷、8 色植物系色票、2 组水彩渐变与冷压水彩纸纹。',
        'en-US': 'Traditional storybook illustration kit: textured wash & dry-edge brushes, botanical swatches, 2 wash gradients, and cold-press paper.',
        'ja-JP': '絵本向けの水彩ウォッシュ＆ドライブラシ、ボタニカル8色パレット、2種の水彩グラデ、冷圧水彩紙テクスチャを収録。',
      },
      author: 'Lumina Community Curated',
      version: '1.0.0',
      tags: ['watercolor', 'storybook', 'brushes', 'palette', 'gradient', 'paper'],
      brushes: [
        {
          id: 'wc-wet-wash',
          name: '溫潤水彩平塗暈染刷',
          category: '繪本水彩資源包',
          size: 54,
          opacity: 0.58,
          hardness: 0.42,
          spacing: 0.09,
          flow: 0.65,
          smoothing: 0.3,
          pressureSize: true,
          pressureOpacity: true,
        },
        {
          id: 'wc-dry-grain',
          name: '水彩紙紋枯筆刷',
          category: '繪本水彩資源包',
          size: 28,
          opacity: 0.8,
          hardness: 0.72,
          spacing: 0.14,
          flow: 0.78,
          smoothing: 0.2,
          pressureSize: true,
          pressureOpacity: true,
        },
      ],
      palettes: [
        {
          id: 'wc-botanical-palette',
          name: '繪本植物系溫潤色盤',
          colors: [
            { hex: '#3d312a', name: 'Sepia Bark' },
            { hex: '#f6efe4', name: 'Warm Cream' },
            { hex: '#d97757', name: 'Terracotta' },
            { hex: '#e9b872', name: 'Honey Ochre' },
            { hex: '#6c9a8b', name: 'Sage Leaf' },
            { hex: '#3e6259', name: 'Pine Moss' },
            { hex: '#6b8eae', name: 'Misty Blue' },
            { hex: '#c87d92', name: 'Rose Tea' },
          ],
        },
      ],
      gradients: [
        {
          id: 'wc-morning-mist',
          name: '晨霧林間水彩',
          stops: [
            { offset: 0, color: '#2f4550' },
            { offset: 0.52, color: '#7ea89c' },
            { offset: 1, color: '#f7f1e3' },
          ],
        },
        {
          id: 'wc-autumn-tea',
          name: '秋日紅茶暖暈',
          stops: [
            { offset: 0, color: '#4a2c2a' },
            { offset: 0.5, color: '#cf7a56' },
            { offset: 1, color: '#f9e5c0' },
          ],
        },
      ],
      paperTextures: [
        {
          id: 'cold-press-heavy',
          name: '冷壓中粗水彩紙紋',
          kind: 'coldPress',
          strength: 0.42,
          scale: 1.15,
          blendMode: 'multiply',
        },
      ],
    },
  },
];

let builtinCache: MarketplaceEntry[] | null = null;

export async function getBuiltinMarketplaceEntries(): Promise<MarketplaceEntry[]> {
  if (builtinCache) return builtinCache;
  const entries: MarketplaceEntry[] = [];
  for (const item of BUNDLED_MANIFESTS) {
    const json = JSON.stringify(item.manifest);
    const sha256 = await computeSha256Hex(json);
    const isGlslShader =
      item.category === 'shader' ||
      ('filters' in item.manifest &&
        Array.isArray(item.manifest.filters) &&
        item.manifest.filters.some((f) => (f as { engine?: string }).engine === 'glsl'));
    entries.push({
      id: item.manifest.id,
      name: item.manifest.name,
      i18nName: item.i18nName,
      description: item.manifest.description ?? '',
      i18nDescription: item.i18nDescription,
      author: item.manifest.author ?? 'Community',
      version: item.manifest.version,
      apiVersion: (item.manifest.apiVersion ?? 1) as 1 | 2 | 3,
      category: item.category,
      entryKind: 'plugin',
      isGlslShader,
      permissions: [...item.manifest.permissions],
      tags: [...item.tags],
      updatedAt: item.updatedAt,
      inlinePackageJson: json,
      sha256,
      source: 'official',
    });
  }
  for (const bundled of BUNDLED_ASSET_PACKS) {
    const pack = bundled.pack;
    const json = JSON.stringify(pack);
    const sha256 = await computeSha256Hex(json);
    entries.push({
      id: pack.id,
      name: pack.name,
      i18nName: pack.i18nName,
      description: pack.description,
      i18nDescription: pack.i18nDescription,
      author: pack.author,
      version: pack.version,
      apiVersion: 2,
      category: 'asset-pack',
      entryKind: 'asset-pack',
      assetSummary: {
        brushes: pack.brushes.length,
        palettes: pack.palettes.length,
        gradients: pack.gradients.length,
        paperTextures: pack.paperTextures.length,
      },
      permissions: ['assets:brushes', 'assets:palettes', 'assets:gradients', 'assets:paper'],
      tags: [...(pack.tags ?? [])],
      updatedAt: bundled.updatedAt,
      inlinePackageJson: json,
      sha256,
      source: 'official',
    });
  }
  builtinCache = entries;
  return entries;
}

// ---------------- Community Index URLs & Offline Cache ----------------

export function getCommunityIndexSources(): CommunityIndexSource[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = JSON.parse(localStorage.getItem(COMMUNITY_SOURCES_KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (s): s is CommunityIndexSource =>
        Boolean(s && typeof s.url === 'string' && typeof s.label === 'string' && typeof s.enabled === 'boolean'),
    );
  } catch {
    return [];
  }
}

function saveCommunityIndexSources(sources: CommunityIndexSource[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(COMMUNITY_SOURCES_KEY, JSON.stringify(sources.slice(0, 12)));
  } catch { /* ignore */ }
}

export function addCommunityIndexSource(rawUrl: string, label?: string): CommunityIndexSource[] {
  const url = validateMarketplaceUrl(rawUrl);
  const existing = getCommunityIndexSources();
  if (existing.some((s) => s.url === url)) return existing;
  const host = new URL(url).hostname;
  const next: CommunityIndexSource[] = [
    ...existing,
    { url, label: (label?.trim() || host).slice(0, 48), enabled: true, addedAt: Date.now() },
  ];
  saveCommunityIndexSources(next);
  return next;
}

export function removeCommunityIndexSource(url: string): CommunityIndexSource[] {
  const next = getCommunityIndexSources().filter((s) => s.url !== url);
  saveCommunityIndexSources(next);
  return next;
}

export function toggleCommunityIndexSource(url: string, enabled: boolean): CommunityIndexSource[] {
  const next = getCommunityIndexSources().map((s) => (s.url === url ? { ...s, enabled } : s));
  saveCommunityIndexSources(next);
  return next;
}

function readOfflineCache(): { items: MarketplaceEntry[]; syncedAt: number } | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null');
    if (raw && Array.isArray(raw.items) && typeof raw.syncedAt === 'number') {
      return raw;
    }
  } catch { /* ignore */ }
  return null;
}

function writeOfflineCache(items: MarketplaceEntry[], syncedAt: number): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(CACHE_KEY, JSON.stringify({ items, syncedAt }));
  } catch { /* ignore */ }
}

function normalizeRemoteEntry(raw: unknown, sourceUrl: string): MarketplaceEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || typeof r.name !== 'string' || typeof r.version !== 'string') return null;
  if (typeof r.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(r.sha256)) return null;
  if (typeof r.packageUrl !== 'string') return null;
  let validPkgUrl: string;
  try {
    validPkgUrl = validateMarketplaceUrl(r.packageUrl);
  } catch {
    return null;
  }
  const cat =
    r.category === 'filter' ||
    r.category === 'shader' ||
    r.category === 'asset-pack' ||
    r.category === 'tool' ||
    r.category === 'workflow' ||
    r.category === 'color' ||
    r.category === 'bridge'
      ? r.category
      : 'workflow';
  const entryKind: 'plugin' | 'asset-pack' =
    r.entryKind === 'asset-pack' || cat === 'asset-pack' ? 'asset-pack' : 'plugin';
  return {
    id: r.id.trim(),
    name: r.name.trim(),
    i18nName: r.i18nName && typeof r.i18nName === 'object' ? (r.i18nName as Record<string, string>) : undefined,
    description: typeof r.description === 'string' ? r.description : '',
    i18nDescription: r.i18nDescription && typeof r.i18nDescription === 'object' ? (r.i18nDescription as Record<string, string>) : undefined,
    author: typeof r.author === 'string' ? r.author : 'Community',
    version: r.version.trim(),
    apiVersion: r.apiVersion === 3 ? 3 : r.apiVersion === 2 ? 2 : 1,
    category: cat,
    entryKind,
    isGlslShader: Boolean(r.isGlslShader || cat === 'shader'),
    permissions: Array.isArray(r.permissions) ? r.permissions.filter((p): p is string => typeof p === 'string') : [],
    tags: Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === 'string') : [],
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : '',
    packageUrl: validPkgUrl,
    sha256: r.sha256.toLowerCase(),
    source: sourceUrl,
  };
}

/** Load built-in + enabled community indexes with automatic offline cache fallback. */
export async function loadMarketplaceCatalog(
  sources: readonly CommunityIndexSource[] = getCommunityIndexSources(),
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<MarketplaceLoadResult> {
  const builtins = await getBuiltinMarketplaceEntries();
  const enabledSources = sources.filter((s) => s.enabled);
  const remoteItems: MarketplaceEntry[] = [];
  const errors: string[] = [];
  let fetchedAnyRemote = false;

  for (const src of enabledSources) {
    try {
      const validUrl = validateMarketplaceUrl(src.url);
      const res = await fetchImpl(validUrl, { method: 'GET' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const doc = (await res.json()) as Partial<MarketplaceIndexDocument>;
      if (!doc || !Array.isArray(doc.items)) throw new Error('Invalid index JSON schema');
      for (const item of doc.items) {
        const parsed = normalizeRemoteEntry(item, validUrl);
        if (parsed) remoteItems.push(parsed);
      }
      fetchedAnyRemote = true;
    } catch (err) {
      errors.push(`${src.label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (fetchedAnyRemote) {
    const now = Date.now();
    writeOfflineCache(remoteItems, now);
    return { items: [...builtins, ...remoteItems], fromCache: false, errors, syncedAt: now };
  }

  if (enabledSources.length > 0) {
    const cached = readOfflineCache();
    if (cached) {
      return { items: [...builtins, ...cached.items], fromCache: true, errors, syncedAt: cached.syncedAt };
    }
  }

  return { items: builtins, fromCache: false, errors, syncedAt: Date.now() };
}

/**
 * Download (or unpack inline) a marketplace plugin package, strictly enforce HTTPS + size limit +
 * SHA-256 digest match, and parse through the sandboxed `parsePlugin` validator before user consent.
 */
export async function fetchAndVerifyMarketplacePlugin(
  entry: MarketplaceEntry,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ manifest: PluginManifest; verifiedSha256: string }> {
  let rawText: string;
  if (entry.inlinePackageJson) {
    rawText = entry.inlinePackageJson;
  } else if (entry.packageUrl) {
    const validUrl = validateMarketplaceUrl(entry.packageUrl);
    const res = await fetchImpl(validUrl, { method: 'GET' });
    if (!res.ok) throw new Error(`Failed to fetch plugin package (HTTP ${res.status}).`);
    rawText = await res.text();
  } else {
    throw new Error('Marketplace entry has neither packageUrl nor bundled payload.');
  }

  const rawBytes = new TextEncoder().encode(rawText);
  if (rawBytes.byteLength > MAX_PLUGIN_BYTES) {
    throw new Error(`Package exceeds maximum allowed size (${Math.round(MAX_PLUGIN_BYTES / 1024)} KiB).`);
  }

  const actualSha = await computeSha256Hex(rawBytes);
  const expectedSha = entry.sha256.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(expectedSha) || actualSha !== expectedSha) {
    throw new Error(`SHA-256 integrity mismatch (expected ${expectedSha.slice(0, 12)}..., got ${actualSha.slice(0, 12)}...).`);
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    throw new Error('Downloaded plugin package is not valid JSON.');
  }
  const manifest = parsePlugin(parsedJson);
  return { manifest, verifiedSha256: actualSha };
}

/**
 * Download (or unpack inline) a Community Asset Pack, enforce HTTPS + size limit +
 * Web Crypto SHA-256 digest verification, and parse through `parseAssetPack` before consent.
 */
export async function fetchAndVerifyMarketplaceAssetPack(
  entry: MarketplaceEntry,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ pack: CommunityAssetPackManifest; verifiedSha256: string }> {
  let rawText: string;
  if (entry.inlinePackageJson) {
    rawText = entry.inlinePackageJson;
  } else if (entry.packageUrl) {
    const validUrl = validateMarketplaceUrl(entry.packageUrl);
    const res = await fetchImpl(validUrl, { method: 'GET' });
    if (!res.ok) throw new Error(`Failed to fetch asset pack (HTTP ${res.status}).`);
    rawText = await res.text();
  } else {
    throw new Error('Marketplace asset pack has neither packageUrl nor bundled payload.');
  }

  const rawBytes = new TextEncoder().encode(rawText);
  if (rawBytes.byteLength > MAX_ASSET_PACK_BYTES) {
    throw new Error(`Asset pack exceeds maximum allowed size (${Math.round(MAX_ASSET_PACK_BYTES / 1024)} KiB).`);
  }

  const actualSha = await computeSha256Hex(rawBytes);
  const expectedSha = entry.sha256.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(expectedSha) || actualSha !== expectedSha) {
    throw new Error(`SHA-256 integrity mismatch (expected ${expectedSha.slice(0, 12)}..., got ${actualSha.slice(0, 12)}...).`);
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    throw new Error('Downloaded asset pack is not valid JSON.');
  }
  const pack = parseAssetPack(parsedJson);
  return { pack, verifiedSha256: actualSha };
}
