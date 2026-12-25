/**
 * Local persistent pose library store for A3.2 Skeleton Rig Animation.
 * Includes built-in cross-character starter poses plus save/delete/import/export.
 */
import type { RigPosePreset } from '@atelier/shared';

const STORAGE_KEY = 'lumina-drift:rig-pose-library:v1';

export const BUILTIN_POSE_PRESETS: ReadonlyArray<RigPosePreset> = [
  {
    id: 'builtin-stand',
    name: '立正',
    createdAt: 0,
    template: 'humanoid',
    bones: [
      { slotTag: 'arm_L', name: '左大臂', angleDelta: 0 },
      { slotTag: 'forearm_L', name: '左小臂', angleDelta: 0 },
      { slotTag: 'arm_R', name: '右大臂', angleDelta: 0 },
      { slotTag: 'forearm_R', name: '右小臂', angleDelta: 0 },
      { slotTag: 'thigh_L', name: '左大腿', angleDelta: 0 },
      { slotTag: 'shin_L', name: '左小腿', angleDelta: 0 },
      { slotTag: 'thigh_R', name: '右大腿', angleDelta: 0 },
      { slotTag: 'shin_R', name: '右小腿', angleDelta: 0 },
    ],
  },
  {
    id: 'builtin-wave',
    name: '揮手',
    createdAt: 0,
    template: 'humanoid',
    bones: [
      { slotTag: 'chest', name: '胸腔', angleDelta: -0.06 },
      { slotTag: 'head', name: '頭部', angleDelta: 0.08 },
      { slotTag: 'arm_R', name: '右大臂', angleDelta: 1.9 },
      { slotTag: 'forearm_R', name: '右小臂', angleDelta: 0.75 },
      { slotTag: 'hand_R', name: '右手', angleDelta: 0.25 },
      { slotTag: 'arm_L', name: '左大臂', angleDelta: -0.15 },
      { slotTag: 'forearm_L', name: '左小臂', angleDelta: -0.35 },
    ],
  },
  {
    id: 'builtin-step',
    name: '跨步',
    createdAt: 0,
    template: 'humanoid',
    bones: [
      { slotTag: 'spine', name: '腰椎', angleDelta: 0.08 },
      { slotTag: 'arm_L', name: '左大臂', angleDelta: -0.55 },
      { slotTag: 'forearm_L', name: '左小臂', angleDelta: -0.6 },
      { slotTag: 'arm_R', name: '右大臂', angleDelta: 0.5 },
      { slotTag: 'forearm_R', name: '右小臂', angleDelta: 0.45 },
      { slotTag: 'thigh_L', name: '左大腿', angleDelta: 0.48 },
      { slotTag: 'shin_L', name: '左小腿', angleDelta: 0.32 },
      { slotTag: 'thigh_R', name: '右大腿', angleDelta: -0.45 },
      { slotTag: 'shin_R', name: '右小腿', angleDelta: -0.25 },
    ],
  },
];

export function loadUserPosePresets(): RigPosePreset[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((p): p is RigPosePreset => Boolean(p && typeof p.id === 'string' && Array.isArray(p.bones)));
  } catch {
    return [];
  }
}

export function saveUserPosePresets(presets: ReadonlyArray<RigPosePreset>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(presets));
  } catch (err) {
    console.warn('[PoseLibrary] Save failed:', err);
  }
}

export function addPosePreset(preset: RigPosePreset): RigPosePreset[] {
  const next = [...loadUserPosePresets(), preset];
  saveUserPosePresets(next);
  return next;
}

export function deletePosePreset(id: string): RigPosePreset[] {
  const next = loadUserPosePresets().filter((p) => p.id !== id);
  saveUserPosePresets(next);
  return next;
}

export function importPosePresetsJson(json: string): RigPosePreset[] {
  const parsed = JSON.parse(json);
  const incoming = Array.isArray(parsed) ? parsed : [parsed];
  const valid = incoming.filter((p): p is RigPosePreset => Boolean(p && typeof p.name === 'string' && Array.isArray(p.bones)));
  const existing = loadUserPosePresets();
  const stamped = valid.map((p) => ({
    ...p,
    id: `pose-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: Date.now(),
  }));
  const next = [...existing, ...stamped];
  saveUserPosePresets(next);
  return next;
}
