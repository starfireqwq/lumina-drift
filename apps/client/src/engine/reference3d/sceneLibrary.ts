/**
 * Built-in CC0 1.0 lightweight architectural & manga background scenes (1m = 1 unit).
 *
 * Every built-in scene spawns as decomposable individual `Obj3D` nodes tagged with a shared
 * `sceneGroupId` and explicit `wallRole` on walls/ceilings, enabling:
 *   - One-click hide walls & automatic camera-side wall culling
 *   - Per-furniture fine-tuning, moving, rotating, hiding, or deleting
 *   - Seamless lineart extraction, 2-tone cel lighting, and 3-layer split
 *
 * License: CC0 1.0 Universal (Original procedural architecture authored for Lumina Drift).
 */
import { isRemodelledProp, newObjectId, type Obj3D, type PropKind, type Scene3DCamera, type Vec3, type WallRole } from './scene3d';

export type BuiltinSceneId =
  | 'jp_classroom'
  | 'modern_bedroom'
  | 'city_corner_stairs'
  | 'cafe_counter'
  | 'fantasy_arch_stairs'
  | 'rooftop_fence';

export interface BuiltinSceneDef {
  id: BuiltinSceneId;
  category: 'interior' | 'urban' | 'fantasy';
  /** Suggested camera placement framing the scene & mannequin cleanly */
  camera: Partial<Scene3DCamera> & { yaw?: number; pitch?: number; fov?: number };
  /** Default autoHideWalls flag when this scene is loaded */
  autoHideWalls: boolean;
  /** Suggested default character spawn position inside the scene */
  characterPos: Vec3;
  /** Number of decomposable nodes generated */
  nodeCount: number;
  build: (groupId: string) => Obj3D[];
}

function node(
  groupId: string,
  prop: PropKind,
  name: string,
  position: Vec3,
  opts: {
    rotation?: Vec3;
    scale?: Vec3;
    color?: string;
    wallRole?: WallRole;
    locked?: boolean;
  } = {},
): Obj3D {
  return {
    id: newObjectId(),
    kind: 'prop',
    prop,
    ...(isRemodelledProp(prop) ? { modelled: true } : {}),
    name,
    position,
    rotation: opts.rotation ?? [0, 0, 0],
    scale: opts.scale ?? [1, 1, 1],
    color: opts.color ?? '#c8ccd4',
    visible: true,
    sceneGroupId: groupId,
    ...(opts.wallRole ? { wallRole: opts.wallRole } : {}),
    ...(opts.locked ? { locked: true } : {}),
  };
}

export const BUILTIN_SCENES: Record<BuiltinSceneId, BuiltinSceneDef> = {
  jp_classroom: {
    id: 'jp_classroom',
    category: 'interior',
    camera: { x: 1.4, z: 0.4, height: 1.45, quarter: 0, yaw: -16, pitch: -4, fov: 48 },
    autoHideWalls: true,
    characterPos: [-0.2, 0, -4.4],
    nodeCount: 15,
    build: (gid) => [
      // Floor (7m × 7m)
      node(gid, 'floor', 'classroom_floor', [0, 0, -4.2], { scale: [1.2, 1, 1.2], color: '#d5c7b2', locked: true }),
      // North wall with blackboard
      node(gid, 'wall', 'wall_north', [0, 0, -7.2], { scale: [1.8, 1.15, 1], color: '#e5e2d9', wallRole: 'north', locked: true }),
      node(gid, 'blackboard', 'blackboard', [0, 0, -7.08], { color: '#3a5a4a' }),
      // Teacher podium + lectern
      node(gid, 'box', 'podium', [0, 0, -6.5], { scale: [2.8, 0.16, 0.9], color: '#c4ab8a' }),
      node(gid, 'table', 'teacher_desk', [0, 0.16, -6.4], { scale: [0.85, 1.1, 0.85], color: '#b5946e' }),
      // West window wall (signature afternoon sun windows)
      node(gid, 'window_wall', 'wall_west_windows', [-3.4, 0, -4.2], { rotation: [0, 90, 0], scale: [1.5, 1.15, 1], color: '#dedbd2', wallRole: 'west', locked: true }),
      // East corridor door wall
      node(gid, 'doorWall', 'wall_east_door', [3.4, 0, -4.2], { rotation: [0, -90, 0], scale: [1.5, 1.15, 1], color: '#dedbd2', wallRole: 'east', locked: true }),
      // South back wall (automatically culled when camera views from +z)
      node(gid, 'wall', 'wall_south', [0, 0, -1.0], { scale: [1.8, 1.15, 1], color: '#e2dfd7', wallRole: 'south', locked: true }),
      // Ceiling
      node(gid, 'ceiling', 'ceiling', [0, 3.0, -4.2], { scale: [1.15, 1, 1.15], color: '#ecebe6', wallRole: 'ceiling', locked: true }),
      // 3×2 decomposable student desk+chair sets
      node(gid, 'school_desk', 'desk_1a', [-1.8, 0, -5.1], { color: '#c6a57a' }),
      node(gid, 'school_desk', 'desk_1b', [-0.4, 0, -5.1], { color: '#c6a57a' }),
      node(gid, 'school_desk', 'desk_1c', [1.0, 0, -5.1], { color: '#c6a57a' }),
      node(gid, 'school_desk', 'desk_2a', [-1.8, 0, -3.5], { color: '#c6a57a' }),
      node(gid, 'school_desk', 'desk_2b', [-0.4, 0, -3.5], { color: '#c6a57a' }),
      node(gid, 'school_desk', 'desk_2c', [1.0, 0, -3.5], { color: '#c6a57a' }),
    ],
  },

  modern_bedroom: {
    id: 'modern_bedroom',
    category: 'interior',
    camera: { x: 1.5, z: -0.6, height: 1.48, quarter: 0, yaw: -20, pitch: -8, fov: 50 },
    autoHideWalls: true,
    characterPos: [0.1, 0, -4.0],
    nodeCount: 12,
    build: (gid) => [
      node(gid, 'floor', 'bedroom_floor', [0, 0, -4.2], { scale: [0.9, 1, 0.9], color: '#cbb79c', locked: true }),
      node(gid, 'wall', 'wall_north', [0, 0, -6.6], { scale: [1.35, 1.1, 1], color: '#eae7e1', wallRole: 'north', locked: true }),
      node(gid, 'window_wall', 'wall_west_window', [-2.6, 0, -4.2], { rotation: [0, 90, 0], scale: [1.2, 1.1, 1], color: '#e5e2dc', wallRole: 'west', locked: true }),
      node(gid, 'doorWall', 'wall_east_door', [2.6, 0, -4.2], { rotation: [0, -90, 0], scale: [1.2, 1.1, 1], color: '#e5e2dc', wallRole: 'east', locked: true }),
      node(gid, 'wall', 'wall_south', [0, 0, -1.7], { scale: [1.35, 1.1, 1], color: '#e7e4de', wallRole: 'south', locked: true }),
      node(gid, 'ceiling', 'ceiling', [0, 2.86, -4.2], { scale: [0.85, 1, 0.85], color: '#f0eee9', wallRole: 'ceiling', locked: true }),
      // Furniture (individually movable)
      node(gid, 'bed', 'bed', [-1.45, 0, -5.3], { color: '#cbd5e1' }),
      node(gid, 'table', 'study_desk', [1.15, 0, -5.9], { color: '#b6946f' }),
      node(gid, 'chair', 'study_chair', [1.15, 0, -5.15], { rotation: [0, 180, 0], color: '#94a3b8' }),
      node(gid, 'laptop', 'desk_laptop', [1.15, 0.75, -5.95], { color: '#64748b' }),
      node(gid, 'bookshelf', 'bookshelf', [2.15, 0, -3.7], { rotation: [0, -90, 0], color: '#a88966' }),
      node(gid, 'school_bag', 'school_bag', [-0.65, 0, -4.5], { rotation: [0, 28, 0], color: '#64748b' }),
    ],
  },

  city_corner_stairs: {
    id: 'city_corner_stairs',
    category: 'urban',
    camera: { x: 1.8, z: 0.9, height: 1.5, quarter: 0, yaw: -18, pitch: 4, fov: 46 },
    autoHideWalls: false,
    characterPos: [-0.35, 0, -3.7],
    nodeCount: 10,
    build: (gid) => [
      node(gid, 'floor', 'street_pavement', [0, 0, -5.0], { scale: [1.8, 1, 1.8], color: '#9ca3af', locked: true }),
      // Raised sidewalk ledge
      node(gid, 'box', 'sidewalk_upper', [-1.8, 0, -6.8], { scale: [4.6, 1.02, 3.2], color: '#b8bec8' }),
      // Wide outdoor concrete steps
      node(gid, 'stairs', 'street_stairs', [0.0, 0, -4.0], { scale: [2.4, 1, 1.15], color: '#c4cad4' }),
      // Corner retaining wall & background building volumes
      node(gid, 'wall', 'corner_wall_left', [-3.4, 0, -5.0], { rotation: [0, 90, 0], scale: [1.4, 1.1, 1], color: '#cbd1db' }),
      node(gid, 'box', 'building_mass_a', [-3.2, 1.02, -7.8], { scale: [3.2, 5.2, 2.6], color: '#d1d5db' }),
      node(gid, 'box', 'building_mass_b', [2.8, 0, -7.8], { scale: [3.4, 6.2, 3.2], color: '#c5cbd4' }),
      // Street furniture
      node(gid, 'street_lamp', 'street_lamp', [1.85, 0, -4.2], { rotation: [0, -155, 0], color: '#6b7280' }),
      node(gid, 'bench', 'street_bench', [-2.2, 0, -3.5], { rotation: [0, 22, 0], color: '#9f8772' }),
      node(gid, 'fence', 'upper_railing', [-1.4, 1.02, -5.25], { scale: [0.75, 0.48, 1], color: '#64748b' }),
      node(gid, 'pillar', 'utility_pole', [2.5, 0, -5.2], { scale: [0.45, 1.8, 0.45], color: '#78716c' }),
    ],
  },

  cafe_counter: {
    id: 'cafe_counter',
    category: 'interior',
    camera: { x: 1.4, z: -0.4, height: 1.42, quarter: 0, yaw: -18, pitch: -4, fov: 48 },
    autoHideWalls: true,
    characterPos: [0.25, 0, -4.1],
    nodeCount: 14,
    build: (gid) => [
      node(gid, 'floor', 'cafe_floor', [0, 0, -4.4], { scale: [1.1, 1, 1.1], color: '#bfa588', locked: true }),
      node(gid, 'wall', 'wall_north', [0, 0, -7.0], { scale: [1.65, 1.15, 1], color: '#d8cfc4', wallRole: 'north', locked: true }),
      node(gid, 'window_wall', 'wall_west_window', [-3.1, 0, -4.4], { rotation: [0, 90, 0], scale: [1.4, 1.15, 1], color: '#dcd4ca', wallRole: 'west', locked: true }),
      node(gid, 'doorWall', 'wall_east_entry', [3.1, 0, -4.4], { rotation: [0, -90, 0], scale: [1.4, 1.15, 1], color: '#dcd4ca', wallRole: 'east', locked: true }),
      node(gid, 'wall', 'wall_south', [0, 0, -1.6], { scale: [1.65, 1.15, 1], color: '#d8cfc4', wallRole: 'south', locked: true }),
      node(gid, 'ceiling', 'ceiling', [0, 3.0, -4.4], { scale: [1.05, 1, 1.05], color: '#e6dfd7', wallRole: 'ceiling', locked: true }),
      // Main cafe bar & stools
      node(gid, 'cafe_counter', 'cafe_counter', [0.5, 0, -5.7], { color: '#8f6b4e' }),
      node(gid, 'bar_stool', 'stool_1', [-0.45, 0, -4.85], { color: '#78716c' }),
      node(gid, 'bar_stool', 'stool_2', [0.45, 0, -4.85], { color: '#78716c' }),
      node(gid, 'bar_stool', 'stool_3', [1.35, 0, -4.85], { color: '#78716c' }),
      // Window booth table + chairs + coffee cup
      node(gid, 'table', 'window_table', [-2.05, 0, -4.1], { scale: [0.75, 1, 0.9], color: '#a88463' }),
      node(gid, 'chair', 'window_chair_1', [-2.05, 0, -4.85], { color: '#8c725a' }),
      node(gid, 'chair', 'window_chair_2', [-2.05, 0, -3.35], { rotation: [0, 180, 0], color: '#8c725a' }),
      node(gid, 'coffee_cup', 'coffee_cup', [-1.95, 0.75, -4.1], { color: '#e5e7eb' }),
    ],
  },

  fantasy_arch_stairs: {
    id: 'fantasy_arch_stairs',
    category: 'fantasy',
    camera: { x: 0.4, z: 1.5, height: 1.45, quarter: 0, yaw: -4, pitch: 8, fov: 50 },
    autoHideWalls: false,
    characterPos: [0, 0, -3.2],
    nodeCount: 10,
    build: (gid) => [
      node(gid, 'floor', 'plaza_floor', [0, 0, -5.5], { scale: [2.2, 1, 2.2], color: '#bfc5cf', locked: true }),
      // Grand stone stairs leading up to sanctuary terrace
      node(gid, 'stairs', 'sanctuary_stairs', [0, 0, -4.4], { scale: [3.2, 1.15, 1.35], color: '#c9cfd8' }),
      node(gid, 'box', 'upper_terrace', [0, 0, -8.3], { scale: [6.5, 1.17, 4.4], color: '#c4cad4' }),
      // Three monumental stone arches
      node(gid, 'arch_gate', 'front_arch', [0, 0, -3.8], { scale: [1.15, 1.15, 1], color: '#d1d5db' }),
      node(gid, 'arch_gate', 'sanctuary_arch', [0, 1.17, -6.5], { scale: [1.25, 1.25, 1.1], color: '#d1d5db' }),
      node(gid, 'arch_gate', 'rear_arch', [0, 1.17, -9.2], { scale: [1.1, 1.1, 1], color: '#cbd5e1' }),
      // Flanking columns & central altar plinth
      node(gid, 'pillar', 'pillar_l', [-2.6, 0, -4.2], { scale: [1.1, 1.25, 1.1], color: '#cbd5e1' }),
      node(gid, 'pillar', 'pillar_r', [2.6, 0, -4.2], { scale: [1.1, 1.25, 1.1], color: '#cbd5e1' }),
      node(gid, 'box', 'altar_base', [0, 1.17, -7.8], { scale: [1.2, 0.85, 0.85], color: '#aeb6c4' }),
      node(gid, 'katana', 'ceremonial_blade', [0.2, 2.02, -7.8], { rotation: [0, 15, 8], color: '#94a3b8' }),
    ],
  },

  rooftop_fence: {
    id: 'rooftop_fence',
    category: 'urban',
    camera: { x: 1.5, z: 0.4, height: 1.48, quarter: 0, yaw: -14, pitch: 2, fov: 46 },
    autoHideWalls: false,
    characterPos: [-0.2, 0, -4.1],
    nodeCount: 9,
    build: (gid) => [
      node(gid, 'floor', 'rooftop_concrete', [0, 0, -4.6], { scale: [1.6, 1, 1.6], color: '#b4bac4', locked: true }),
      // Low concrete parapet curb along the edge
      node(gid, 'box', 'parapet_north', [0, 0, -6.9], { scale: [8.4, 0.42, 0.3], color: '#cbd1db' }),
      node(gid, 'box', 'parapet_west', [-4.1, 0, -4.6], { scale: [0.3, 0.42, 5.2], color: '#cbd1db' }),
      // Iconic school rooftop wire-mesh fences
      node(gid, 'fence', 'fence_north_l', [-1.9, 0.42, -6.9], { color: '#94a3b8' }),
      node(gid, 'fence', 'fence_north_r', [2.1, 0.42, -6.9], { color: '#94a3b8' }),
      node(gid, 'fence', 'fence_west', [-4.1, 0.42, -4.8], { rotation: [0, 90, 0], scale: [1.1, 1, 1], color: '#94a3b8' }),
      // Stairwell access house + steel door
      node(gid, 'doorWall', 'stairwell_door', [3.2, 0, -4.8], { rotation: [0, -90, 0], scale: [0.95, 1.05, 1], color: '#d1d5db' }),
      node(gid, 'box', 'stairwell_roof', [4.2, 0, -4.8], { scale: [2.1, 2.75, 3.8], color: '#c4cad4' }),
      node(gid, 'bench', 'rooftop_bench', [-1.8, 0, -5.6], { rotation: [0, 12, 0], color: '#8f9aa8' }),
    ],
  },
};

export const BUILTIN_SCENE_IDS = Object.keys(BUILTIN_SCENES) as BuiltinSceneId[];

/** Create a decomposable set of Obj3D nodes for a built-in scene */
export function buildBuiltinSceneObjects(id: BuiltinSceneId): { groupId: string; def: BuiltinSceneDef; objects: Obj3D[] } {
  const def = BUILTIN_SCENES[id];
  const groupId = `scene_${id}_${Date.now().toString(36)}`;
  return { groupId, def, objects: def.build(groupId) };
}
