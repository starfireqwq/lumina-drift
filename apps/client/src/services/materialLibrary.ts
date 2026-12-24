/**
 * Unified Material Library service:
 * Stores and filters images/textures, paper/screentone patterns, brushes/material presets,
 * gradient sets, 3D props/imported models, 3D poses, and environment panoramas.
 */
import { useSyncExternalStore } from 'react';
import type { AmbientPresetId, MannequinPose, ModelFormat, PropKind } from '../engine/reference3d/scene3d';
import { MANNEQUIN_POSES } from '../engine/reference3d/scene3d';
import type { MaterialBrushPresetId } from '../engine/materialBrush';
import { readMaterials, splitMaterial, writeMaterials } from './materialStorage';

export type MaterialCategory =
  | 'image'
  | 'texture'
  | 'brush'
  | 'gradient'
  | 'model3d'
  | 'pose3d'
  | 'panorama';

export interface MaterialFolder {
  id: string;
  name: string;
  parentId: string | null;
  builtin?: boolean;
  /** Optional category filter bound to built-in root folders */
  category?: MaterialCategory;
}

export type MaterialPayload =
  | { kind: 'image'; dataUrl: string; blendMode?: string; opacity?: number }
  | { kind: 'texture'; pattern: 'watercolor_paper' | 'gold_grain' | 'halftone_dots' | 'sparkles'; dataUrl?: string }
  | { kind: 'brush'; materialPreset?: Exclude<MaterialBrushPresetId, 'custom'>; suggestedColor?: string; brushJson?: Record<string, unknown> }
  | { kind: 'gradient'; stops: Array<{ pos: number; color: string }> }
  | { kind: 'model3d'; prop?: PropKind; mannequin?: boolean; modelHash?: string; modelFormat?: ModelFormat; color?: string }
  | { kind: 'pose3d'; pose: MannequinPose }
  | { kind: 'panorama'; preset?: AmbientPresetId; imageDataUrl?: string };

export interface MaterialItem {
  id: string;
  name: string;
  category: MaterialCategory;
  folderId: string;
  tags: string[];
  builtin?: boolean;
  thumbnail: string;
  createdAt: number;
  payload: MaterialPayload;
}

export const MATERIAL_DRAG_MIME = 'application/x-lumina-material-id';

const STORAGE_KEY = 'lumina_material_library_v1';

const svgDataUrl = (svg: string) => `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;

export const BUILTIN_MATERIAL_FOLDERS: readonly MaterialFolder[] = [
  { id: 'all', name: 'All Materials', parentId: null, builtin: true },
  { id: 'cat_image', name: 'Images & Stamps', parentId: 'all', builtin: true, category: 'image' },
  { id: 'cat_texture', name: 'Paper & Patterns', parentId: 'all', builtin: true, category: 'texture' },
  { id: 'cat_brush', name: 'Material Brushes', parentId: 'all', builtin: true, category: 'brush' },
  { id: 'cat_gradient', name: 'Gradients', parentId: 'all', builtin: true, category: 'gradient' },
  { id: 'cat_3d', name: '3D Objects & Poses', parentId: 'all', builtin: true, category: 'model3d' },
  { id: 'cat_panorama', name: 'Environment Lights', parentId: 'all', builtin: true, category: 'panorama' },
  { id: 'user_custom', name: 'My Materials', parentId: 'all', builtin: true },
];

export const BUILTIN_MATERIAL_ITEMS: readonly MaterialItem[] = [
  // --- 3D Objects ---
  {
    id: 'builtin_3d_folded_card',
    name: '對折賀卡 (3D 可直繪)',
    category: 'model3d',
    folderId: 'cat_3d',
    tags: ['3D', '卡片', '燙金', '可直繪'],
    builtin: true,
    createdAt: 1,
    thumbnail: svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#18181b"/><polygon points="14,22 48,28 48,76 14,70" fill="#f8fafc" stroke="#94a3b8" stroke-width="1.5"/><polygon points="48,28 82,22 82,70 48,76" fill="#e2e8f0" stroke="#94a3b8" stroke-width="1.5"/><circle cx="31" cy="49" r="10" fill="#facc15"/><path d="M56 44h18M56 53h14" stroke="#ca8a04" stroke-width="3" stroke-linecap="round"/></svg>`),
    payload: { kind: 'model3d', prop: 'folded_card', color: '#f8fafc' },
  },
  {
    id: 'builtin_3d_flat_card',
    name: '立體畫卡 (3D 可直繪)',
    category: 'model3d',
    folderId: 'cat_3d',
    tags: ['3D', '畫紙', '燙金', '可直繪'],
    builtin: true,
    createdAt: 2,
    thumbnail: svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#18181b"/><rect x="22" y="14" width="52" height="68" rx="3" fill="#f8fafc" stroke="#cbd5e1" stroke-width="2"/><path d="M32 54 L48 30 L64 54 Z" fill="#f59e0b"/></svg>`),
    payload: { kind: 'model3d', prop: 'flat_card', color: '#f8fafc' },
  },
  {
    id: 'builtin_3d_mug',
    name: '陶瓷馬克杯 (3D)',
    category: 'model3d',
    folderId: 'cat_3d',
    tags: ['3D', '杯子', '器皿', '可直繪'],
    builtin: true,
    createdAt: 3,
    thumbnail: svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#18181b"/><rect x="24" y="24" width="38" height="48" rx="6" fill="#e2e8f0"/><path d="M62 34 C76 34 76 60 62 60" fill="none" stroke="#cbd5e1" stroke-width="6"/></svg>`),
    payload: { kind: 'model3d', prop: 'mug', color: '#f1f5f9' },
  },
  {
    id: 'builtin_3d_mannequin',
    name: '標準人偶 (3D)',
    category: 'model3d',
    folderId: 'cat_3d',
    tags: ['3D', '人物', '人偶'],
    builtin: true,
    createdAt: 4,
    thumbnail: svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#18181b"/><circle cx="48" cy="22" r="9" fill="#cbd5e1"/><rect x="38" y="34" width="20" height="24" rx="5" fill="#94a3b8"/><rect x="27" y="35" width="8" height="24" rx="4" fill="#cbd5e1"/><rect x="61" y="35" width="8" height="24" rx="4" fill="#cbd5e1"/><rect x="39" y="60" width="7" height="24" rx="3" fill="#cbd5e1"/><rect x="50" y="60" width="7" height="24" rx="3" fill="#cbd5e1"/></svg>`),
    payload: { kind: 'model3d', mannequin: true },
  },
  {
    id: 'builtin_3d_sphere',
    name: '球體光影參考 (3D)',
    category: 'model3d',
    folderId: 'cat_3d',
    tags: ['3D', '球體', '光影', '可直繪'],
    builtin: true,
    createdAt: 5,
    thumbnail: svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><defs><radialGradient id="g" cx="35%" cy="30%" r="65%"><stop offset="0%" stop-color="#fff"/><stop offset="65%" stop-color="#94a3b8"/><stop offset="100%" stop-color="#1e293b"/></radialGradient></defs><rect width="96" height="96" fill="#18181b"/><circle cx="48" cy="48" r="28" fill="url(#g)"/></svg>`),
    payload: { kind: 'model3d', prop: 'sphere', color: '#e2e8f0' },
  },
  // --- 3D Poses ---
  {
    id: 'builtin_pose_wave',
    name: '揮手姿勢',
    category: 'pose3d',
    folderId: 'cat_3d',
    tags: ['3D', '姿勢', '人物'],
    builtin: true,
    createdAt: 6,
    thumbnail: svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#18181b"/><circle cx="48" cy="24" r="8" fill="#a5b4fc"/><path d="M48 34v24M48 40l18-16M48 40l-14 14M48 58l-10 22M48 58l10 22" stroke="#e0e7ff" stroke-width="5" stroke-linecap="round"/></svg>`),
    payload: { kind: 'pose3d', pose: MANNEQUIN_POSES.wave ?? {} },
  },
  {
    id: 'builtin_pose_sit',
    name: '坐姿',
    category: 'pose3d',
    folderId: 'cat_3d',
    tags: ['3D', '姿勢', '人物'],
    builtin: true,
    createdAt: 7,
    thumbnail: svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#18181b"/><circle cx="42" cy="24" r="8" fill="#a5b4fc"/><path d="M42 34v22h18v22M42 42l14 10" stroke="#e0e7ff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>`),
    payload: { kind: 'pose3d', pose: MANNEQUIN_POSES.sit ?? {} },
  },
  {
    id: 'builtin_pose_run',
    name: '奔跑姿勢',
    category: 'pose3d',
    folderId: 'cat_3d',
    tags: ['3D', '姿勢', '動作'],
    builtin: true,
    createdAt: 8,
    thumbnail: svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#18181b"/><circle cx="54" cy="22" r="8" fill="#a5b4fc"/><path d="M52 32l-6 22M49 38l18 6M49 38l-16-4M46 54l16 14M46 54l-18 16" stroke="#e0e7ff" stroke-width="5" stroke-linecap="round"/></svg>`),
    payload: { kind: 'pose3d', pose: MANNEQUIN_POSES.run ?? {} },
  },
  // --- Foil layers ---
  {
    id: 'builtin_brush_gold_foil',
    name: '燙金圖層',
    category: 'brush',
    folderId: 'cat_brush',
    tags: ['圖層', '燙金', '金屬', '材質'],
    builtin: true,
    createdAt: 9,
    thumbnail: svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><defs><linearGradient id="gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#fffbeb"/><stop offset="35%" stop-color="#facc15"/><stop offset="70%" stop-color="#a16207"/><stop offset="100%" stop-color="#fde047"/></linearGradient></defs><rect width="96" height="96" fill="#18181b"/><path d="M18 66 C34 26 58 70 78 30" fill="none" stroke="url(#gold)" stroke-width="14" stroke-linecap="round"/></svg>`),
    payload: { kind: 'brush', materialPreset: 'gold_foil', suggestedColor: '#f5c542' },
  },
  {
    id: 'builtin_brush_silver',
    name: '亮面銀圖層',
    category: 'brush',
    folderId: 'cat_brush',
    tags: ['圖層', '銀箔', '金屬', '材質'],
    builtin: true,
    createdAt: 10,
    thumbnail: svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><defs><linearGradient id="sil" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#ffffff"/><stop offset="45%" stop-color="#94a3b8"/><stop offset="75%" stop-color="#f1f5f9"/><stop offset="100%" stop-color="#475569"/></linearGradient></defs><rect width="96" height="96" fill="#18181b"/><path d="M18 66 C34 26 58 70 78 30" fill="none" stroke="url(#sil)" stroke-width="14" stroke-linecap="round"/></svg>`),
    payload: { kind: 'brush', materialPreset: 'glossy_silver', suggestedColor: '#e2e8f0' },
  },
  {
    id: 'builtin_brush_lacquer',
    name: '亮漆釉面圖層',
    category: 'brush',
    folderId: 'cat_brush',
    tags: ['圖層', '光澤', '材質'],
    builtin: true,
    createdAt: 11,
    thumbnail: svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><defs><radialGradient id="lac" cx="30%" cy="28%"><stop offset="0%" stop-color="#ffffff"/><stop offset="28%" stop-color="#f87171"/><stop offset="78%" stop-color="#b91c1c"/></radialGradient></defs><rect width="96" height="96" fill="#18181b"/><circle cx="48" cy="48" r="26" fill="url(#lac)"/></svg>`),
    payload: { kind: 'brush', materialPreset: 'lacquer', suggestedColor: '#dc2626' },
  },
  {
    id: 'builtin_brush_emboss',
    name: '立體壓紋圖層',
    category: 'brush',
    folderId: 'cat_brush',
    tags: ['圖層', '凹凸', '浮雕', '材質'],
    builtin: true,
    createdAt: 12,
    thumbnail: svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#18181b"/><circle cx="48" cy="48" r="24" fill="#cbd5e1" stroke="#ffffff" stroke-width="3"/><circle cx="48" cy="48" r="14" fill="#94a3b8"/></svg>`),
    payload: { kind: 'brush', materialPreset: 'emboss', suggestedColor: '#f8fafc' },
  },
  // --- Paper & Textures ---
  {
    id: 'builtin_tex_paper',
    name: '細紋水彩紙材質',
    category: 'texture',
    folderId: 'cat_texture',
    tags: ['紙張', '材質', '貼圖'],
    builtin: true,
    createdAt: 13,
    thumbnail: svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#f5f1e6"/><path d="M0 16h96M0 32h96M0 48h96M0 64h96M0 80h96" stroke="#e5dec9" stroke-width="1"/><path d="M16 0v96M32 0v96M48 0v96M64 0v96M80 0v96" stroke="#ece6d4" stroke-width="1"/></svg>`),
    payload: { kind: 'texture', pattern: 'watercolor_paper' },
  },
  {
    id: 'builtin_tex_dots',
    name: '漫畫點狀網點',
    category: 'texture',
    folderId: 'cat_texture',
    tags: ['網點', '漫畫', '材質'],
    builtin: true,
    createdAt: 14,
    thumbnail: svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#ffffff"/><g fill="#18181b"><circle cx="16" cy="16" r="4"/><circle cx="40" cy="16" r="4"/><circle cx="64" cy="16" r="4"/><circle cx="88" cy="16" r="4"/><circle cx="28" cy="36" r="4"/><circle cx="52" cy="36" r="4"/><circle cx="76" cy="36" r="4"/><circle cx="16" cy="56" r="4"/><circle cx="40" cy="56" r="4"/><circle cx="64" cy="56" r="4"/><circle cx="88" cy="56" r="4"/><circle cx="28" cy="76" r="4"/><circle cx="52" cy="76" r="4"/><circle cx="76" cy="76" r="4"/></g></svg>`),
    payload: { kind: 'texture', pattern: 'halftone_dots' },
  },
  {
    id: 'builtin_tex_sparkles',
    name: '閃光星芒裝飾',
    category: 'texture',
    folderId: 'cat_texture',
    tags: ['星芒', '裝飾', '貼圖'],
    builtin: true,
    createdAt: 15,
    thumbnail: svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#18181b"/><path d="M48 16 L54 42 L80 48 L54 54 L48 80 L42 54 L16 48 L42 42 Z" fill="#fef08a"/><circle cx="24" cy="24" r="3" fill="#fde047"/><circle cx="74" cy="72" r="4" fill="#facc15"/></svg>`),
    payload: { kind: 'texture', pattern: 'sparkles' },
  },
  // --- Gradients ---
  {
    id: 'builtin_grad_gold',
    name: '金屬燙金漸層',
    category: 'gradient',
    folderId: 'cat_gradient',
    tags: ['漸層', '燙金', '金屬'],
    builtin: true,
    createdAt: 16,
    thumbnail: svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><defs><linearGradient id="g1" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#422006"/><stop offset="35%" stop-color="#eab308"/><stop offset="55%" stop-color="#fef9c3"/><stop offset="80%" stop-color="#ca8a04"/><stop offset="100%" stop-color="#422006"/></linearGradient></defs><rect width="96" height="96" fill="url(#g1)"/></svg>`),
    payload: { kind: 'gradient', stops: [{ pos: 0, color: '#422006' }, { pos: 0.35, color: '#eab308' }, { pos: 0.55, color: '#fef9c3' }, { pos: 0.8, color: '#ca8a04' }, { pos: 1, color: '#422006' }] },
  },
  {
    id: 'builtin_grad_sunset',
    name: '暮光晚霞漸層',
    category: 'gradient',
    folderId: 'cat_gradient',
    tags: ['漸層', '天空', '晚霞'],
    builtin: true,
    createdAt: 17,
    thumbnail: svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><defs><linearGradient id="g2" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#1e1b4b"/><stop offset="45%" stop-color="#db2777"/><stop offset="80%" stop-color="#fb923c"/><stop offset="100%" stop-color="#fef08a"/></linearGradient></defs><rect width="96" height="96" fill="url(#g2)"/></svg>`),
    payload: { kind: 'gradient', stops: [{ pos: 0, color: '#1e1b4b' }, { pos: 0.45, color: '#db2777' }, { pos: 0.8, color: '#fb923c' }, { pos: 1, color: '#fef08a' }] },
  },
  // --- Environment Panoramas ---
  {
    id: 'builtin_env_metallic',
    name: '高反差金屬反光棚',
    category: 'panorama',
    folderId: 'cat_panorama',
    tags: ['環境光', '全景', '燙金', '棚燈'],
    builtin: true,
    createdAt: 18,
    thumbnail: svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#0f172a"/><rect x="10" y="14" width="32" height="16" rx="4" fill="#ffffff"/><rect x="52" y="18" width="34" height="16" rx="4" fill="#fef08a"/><rect x="20" y="54" width="56" height="10" rx="3" fill="#38bdf8" opacity="0.7"/></svg>`),
    payload: { kind: 'panorama', preset: 'metallicStudio' },
  },
  {
    id: 'builtin_env_studio',
    name: '白棚柔光環境',
    category: 'panorama',
    folderId: 'cat_panorama',
    tags: ['環境光', '全景', '棚燈'],
    builtin: true,
    createdAt: 19,
    thumbnail: svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#f8fafc"/><stop offset="55%" stop-color="#cbd5e1"/><stop offset="100%" stop-color="#475569"/></linearGradient></defs><rect width="96" height="96" fill="url(#s)"/></svg>`),
    payload: { kind: 'panorama', preset: 'studio' },
  },
  {
    id: 'builtin_env_warmsun',
    name: '暖陽藍天環境',
    category: 'panorama',
    folderId: 'cat_panorama',
    tags: ['環境光', '全景', '晴天'],
    builtin: true,
    createdAt: 20,
    thumbnail: svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><defs><linearGradient id="w" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#38bdf8"/><stop offset="50%" stop-color="#fde68a"/><stop offset="100%" stop-color="#785a46"/></linearGradient></defs><rect width="96" height="96" fill="url(#w)"/><circle cx="68" cy="28" r="10" fill="#ffffff"/></svg>`),
    payload: { kind: 'panorama', preset: 'warmSun' },
  },
  {
    id: 'builtin_env_night',
    name: '冷色夜景環境',
    category: 'panorama',
    folderId: 'cat_panorama',
    tags: ['環境光', '全景', '夜景'],
    builtin: true,
    createdAt: 21,
    thumbnail: svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><defs><linearGradient id="n" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#0f172a"/><stop offset="55%" stop-color="#1d4ed8"/><stop offset="100%" stop-color="#09090b"/></linearGradient></defs><rect width="96" height="96" fill="url(#n)"/><circle cx="30" cy="30" r="8" fill="#bae6fd" opacity="0.85"/><circle cx="68" cy="40" r="7" fill="#c084fc" opacity="0.75"/></svg>`),
    payload: { kind: 'panorama', preset: 'coolNight' },
  },
];

export interface MaterialFilterQuery {
  folderId?: string;
  category?: MaterialCategory | 'all';
  tags?: string[];
  search?: string;
}

export function filterMaterialItems(
  items: readonly MaterialItem[],
  folders: readonly MaterialFolder[],
  query: MaterialFilterQuery,
): MaterialItem[] {
  const q = (query.search ?? '').trim().toLowerCase();
  const folder = folders.find((f) => f.id === query.folderId);
  const reqTags = (query.tags ?? []).map((t) => t.toLowerCase());

  // Collect descendant folder IDs for hierarchical folder browsing
  const allowedFolders = new Set<string>();
  if (query.folderId && query.folderId !== 'all') {
    const walk = (id: string) => {
      allowedFolders.add(id);
      for (const f of folders) {
        if (f.parentId === id && !allowedFolders.has(f.id)) walk(f.id);
      }
    };
    walk(query.folderId);
  }

  return items.filter((item) => {
    if (query.category && query.category !== 'all' && item.category !== query.category) return false;
    if (query.folderId && query.folderId !== 'all') {
      if (folder?.builtin && folder.category) {
        // Built-in category folders show matching categories (cat_3d shows both model3d and pose3d)
        const match3d = folder.id === 'cat_3d' && (item.category === 'model3d' || item.category === 'pose3d');
        if (!match3d && item.category !== folder.category && !allowedFolders.has(item.folderId)) return false;
      } else if (!allowedFolders.has(item.folderId)) {
        return false;
      }
    }
    if (reqTags.length > 0) {
      const itemTags = new Set(item.tags.map((t) => t.toLowerCase()));
      for (const tag of reqTags) {
        if (!itemTags.has(tag)) return false;
      }
    }
    if (q) {
      const hay = `${item.name} ${item.tags.join(' ')} ${item.category}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/** Generate a procedural Canvas for built-in paper / pattern / sparkle texture materials */
export function renderProceduralTextureCanvas(
  pattern: 'watercolor_paper' | 'gold_grain' | 'halftone_dots' | 'sparkles',
  width: number,
  height: number,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(64, Math.min(2048, width));
  canvas.height = Math.max(64, Math.min(2048, height));
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const w = canvas.width;
  const h = canvas.height;

  if (pattern === 'watercolor_paper') {
    ctx.fillStyle = '#f6f2e9';
    ctx.fillRect(0, 0, w, h);
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    let seed = 1337;
    for (let i = 0; i < d.length; i += 4) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const n = ((seed >>> 24) - 128) * 0.14;
      d[i] = Math.max(0, Math.min(255, d[i] + n));
      d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n));
      d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n));
    }
    ctx.putImageData(img, 0, 0);
  } else if (pattern === 'halftone_dots') {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(20, 24, 32, 0.72)';
    const step = Math.max(10, Math.round(Math.min(w, h) / 48));
    const r = step * 0.24;
    for (let y = 0; y < h + step; y += step) {
      const offset = (Math.floor(y / step) % 2) * (step * 0.5);
      for (let x = -step; x < w + step; x += step) {
        ctx.beginPath();
        ctx.arc(x + offset, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (pattern === 'sparkles') {
    ctx.clearRect(0, 0, w, h);
    let seed = 4242;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed >>> 0) / 0xffffffff;
    };
    for (let i = 0; i < 42; i++) {
      const cx = rand() * w;
      const cy = rand() * h;
      const s = 8 + rand() * Math.min(w, h) * 0.04;
      ctx.fillStyle = i % 3 === 0 ? '#fef08a' : '#ffffff';
      ctx.beginPath();
      ctx.moveTo(cx, cy - s);
      ctx.quadraticCurveTo(cx + s * 0.15, cy - s * 0.15, cx + s, cy);
      ctx.quadraticCurveTo(cx + s * 0.15, cy + s * 0.15, cx, cy + s);
      ctx.quadraticCurveTo(cx - s * 0.15, cy + s * 0.15, cx - s, cy);
      ctx.quadraticCurveTo(cx - s * 0.15, cy - s * 0.15, cx, cy - s);
      ctx.fill();
    }
  } else {
    // gold_grain
    ctx.fillStyle = '#eab308';
    ctx.fillRect(0, 0, w, h);
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    let seed = 9001;
    for (let i = 0; i < d.length; i += 4) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const n = ((seed >>> 24) - 128) * 0.45;
      d[i] = Math.max(0, Math.min(255, d[i] + n));
      d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n * 0.85));
      d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n * 0.3));
    }
    ctx.putImageData(img, 0, 0);
  }
  return canvas;
}

interface StoredState {
  folders: MaterialFolder[];
  items: MaterialItem[];
}

function loadUserState(): StoredState {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (raw && typeof raw === 'object') {
      return {
        folders: Array.isArray(raw.folders) ? raw.folders : [],
        items: Array.isArray(raw.items) ? raw.items : [],
      };
    }
  } catch { /* ignore */ }
  return { folders: [], items: [] };
}

let userState: StoredState = loadUserState();
let rev = 0;
const listeners = new Set<() => void>();

const saveFailedListeners = new Set<() => void>();
/** What storage holds, to write only what changed */
let savedItems = new Map<string, MaterialItem>();
let savedFolders: MaterialFolder[] = [];
/** Deleted before storage had been read */
const deletedEarly = new Set<string>();
let loaded: Promise<void> | null = null;
let writes: Promise<boolean> = Promise.resolve(true);

function publish() {
  rev += 1;
  listeners.forEach((fn) => fn());
}

/** Storage is read once; what is in localStorage comes from 1.8.7 or older and moves over */
function load(): Promise<void> {
  loaded ??= readMaterials().then(({ items, folders }) => {
    savedItems = new Map(items.map((item) => [item.id, item]));
    savedFolders = folders;
    const here = new Set(userState.items.map((item) => item.id));
    const known = new Set(userState.folders.map((folder) => folder.id));
    userState = {
      items: [...userState.items, ...items.filter((item) => !here.has(item.id) && !deletedEarly.has(item.id))],
      folders: [...folders.filter((folder) => !known.has(folder.id) && !deletedEarly.has(folder.id)), ...userState.folders],
    };
    publish();
    if (localStorage.getItem(STORAGE_KEY)) void save();
  });
  return loaded;
}

/** Writes what changed since the last time; false when it could not be stored */
function save(): Promise<boolean> {
  writes = writes.then(async () => {
    try {
      await load();
      const state = userState;
      const put = await Promise.all(state.items.filter((item) => savedItems.get(item.id) !== item).map(async (item) => ({ from: item, ...await splitMaterial(item) })));
      const here = new Set(state.items.map((item) => item.id));
      const remove = [...savedItems.keys()].filter((id) => !here.has(id));
      const folders = state.folders === savedFolders ? undefined : state.folders;
      if (put.length || remove.length || folders) await writeMaterials({ put, remove, folders });
      const small = new Map(put.map(({ from, item }) => [from, item]));
      savedItems = new Map(state.items.map((item) => [item.id, small.get(item) ?? item]));
      savedFolders = state.folders;
      // The large pictures are in storage now: let go of them here
      userState = { ...userState, items: userState.items.map((item) => small.get(item) ?? item) };
      publish();
      localStorage.removeItem(STORAGE_KEY);
      return true;
    } catch {
      // Storage is closed to us (some private windows): the small space is better than nothing
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(userState));
        return true;
      } catch {
        saveFailedListeners.forEach((fn) => fn());
        return false;
      }
    }
  });
  return writes;
}

function persist() {
  publish();
  void save();
}

export const materialLibraryStore = {
  subscribe(fn: () => void) {
    listeners.add(fn);
    void load().catch(() => {});
    return () => { listeners.delete(fn); };
  },
  /** Called when a change could not be stored */
  onSaveFailed(fn: () => void) {
    saveFailedListeners.add(fn);
    return () => { saveFailedListeners.delete(fn); };
  },
  /** After everything asked so far has been stored (true) or could not be (false) */
  settled: () => writes,
  getRevision: () => rev,
  getFolders(): MaterialFolder[] {
    return [...BUILTIN_MATERIAL_FOLDERS, ...userState.folders];
  },
  getItems(): MaterialItem[] {
    return [...userState.items, ...BUILTIN_MATERIAL_ITEMS];
  },
  getItem(id: string): MaterialItem | undefined {
    return userState.items.find((i) => i.id === id) ?? BUILTIN_MATERIAL_ITEMS.find((i) => i.id === id);
  },
  getAllTags(): string[] {
    const set = new Set<string>();
    for (const item of materialLibraryStore.getItems()) {
      for (const tag of item.tags) set.add(tag);
    }
    return [...set];
  },
  addFolder(name: string, parentId = 'user_custom'): MaterialFolder {
    const folder: MaterialFolder = {
      id: `mf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name: name.trim().slice(0, 48) || 'New Folder',
      parentId,
    };
    userState = { ...userState, folders: [...userState.folders, folder] };
    persist();
    return folder;
  },
  deleteFolder(id: string) {
    deletedEarly.add(id);
    userState = {
      folders: userState.folders.filter((f) => f.id !== id && f.parentId !== id),
      items: userState.items.map((item) => (item.folderId === id ? { ...item, folderId: 'user_custom' } : item)),
    };
    persist();
  },
  addItem(item: Omit<MaterialItem, 'id' | 'createdAt'>): MaterialItem {
    const created: MaterialItem = {
      ...item,
      id: `mat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      createdAt: Date.now(),
    };
    userState = { ...userState, items: [created, ...userState.items] };
    persist();
    return created;
  },
  updateItemTags(id: string, tags: string[]) {
    const clean = [...new Set(tags.map((t) => t.trim()).filter(Boolean))].slice(0, 20);
    userState = {
      ...userState,
      items: userState.items.map((item) => (item.id === id ? { ...item, tags: clean } : item)),
    };
    persist();
  },
  deleteItem(id: string) {
    deletedEarly.add(id);
    userState = { ...userState, items: userState.items.filter((i) => i.id !== id) };
    persist();
  },
};

export function useMaterialLibrary() {
  useSyncExternalStore(materialLibraryStore.subscribe, materialLibraryStore.getRevision, materialLibraryStore.getRevision);
  return {
    folders: materialLibraryStore.getFolders(),
    items: materialLibraryStore.getItems(),
    allTags: materialLibraryStore.getAllTags(),
  };
}
