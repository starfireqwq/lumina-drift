/**
 * Keeps the 3D reference scene the same for everyone in a shared room (server room or P2P room).
 *
 * Only the light part travels: objects (poses, blocks, where imported models stand), the camera and
 * the light, a few KB. Imported model files never do; a painter with the same file sees the model,
 * others a stand-in box. Each painter keeps their own overlay settings and ruler link. Last writer
 * wins, the same as the room's grid and swatches.
 *
 * The transport (socket or P2P session) is plugged in by SocketContext; this module only decides
 * when to send and how to apply what arrives.
 */
import { normalizeCameraConfig, type CameraPerspectiveConfig } from '@atelier/shared';
import { RulerManager } from '../RulerManager';
import { SHARED_SCENE3D_MAX_CHARS, sharedScene3D, type SharedScene3D } from './scene3d';
import { scene3dStore } from './scene3dStore';

export type Scene3DSender = (canvasId: string, scene: SharedScene3D) => void;

/** Sends at most this often while something is dragged; the last state always goes out */
const SEND_INTERVAL_MS = 80;

let sender: Scene3DSender | null = null;
let roomCanvasId: string | null = null;
/** The room has a scene (someone shared one): from then on every change here is shared */
let roomHasScene = false;
/** The shared state last sent or received, so an arriving change is not sent back */
let lastJson = '';
let applying = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let lastSentAt = 0;
let started = false;
/** The room's answer when it came before the room was set here (it may beat React's effect) */
let early: { canvasId: string; raw: unknown; at: number } | null = null;

/** The ruler's camera when the scene follows it (then the ruler is the 3D camera's lens) */
function linkedRulerLens(): CameraPerspectiveConfig | null {
  const scene = scene3dStore.get();
  const state = RulerManager.getInstance().state;
  if (!scene.linkRuler || state.perspective.mode !== 'camera') return null;
  return normalizeCameraConfig(state.perspective.camera);
}

function current(): { id: string; shared: SharedScene3D; json: string } | null {
  const id = scene3dStore.getCanvasId();
  if (!id || id !== roomCanvasId) return null;
  const scene = scene3dStore.get();
  const shared = sharedScene3D(scene, linkedRulerLens() ?? scene.camera.lens);
  return { id, shared, json: JSON.stringify(shared) };
}

function flush() {
  timer = null;
  if (!sender) return;
  const cur = current();
  if (!cur || cur.json === lastJson) return;
  if (cur.json.length > SHARED_SCENE3D_MAX_CHARS) return;
  lastJson = cur.json;
  lastSentAt = Date.now();
  roomHasScene = true;
  sender(cur.id, cur.shared);
}

function onLocalChange() {
  if (!sender || applying) return;
  const cur = current();
  if (!cur || cur.json === lastJson) return;
  // Someone who never used the 3D panel on this canvas does not push their ruler into the room
  if (!roomHasScene && !scene3dStore.forCanvas(cur.id)) return;
  if (timer) return;
  timer = setTimeout(flush, Math.max(0, SEND_INTERVAL_MS - (Date.now() - lastSentAt)));
}

function start() {
  if (started) return;
  started = true;
  scene3dStore.subscribe(onLocalChange);
  RulerManager.getInstance().subscribe(() => onLocalChange());
}

export const scene3dSync = {
  /**
   * The room this painter is in now (null when painting alone). The room's answer comes next, as
   * `receive(canvasId, scene)`, or `receive(canvasId, null)` when the room has no scene yet.
   */
  setRoom(canvasId: string | null, send: Scene3DSender | null) {
    start();
    if (timer) clearTimeout(timer);
    timer = null;
    roomCanvasId = canvasId;
    sender = canvasId ? send : null;
    roomHasScene = false;
    lastJson = '';
    const pending = early;
    early = null;
    if (canvasId && pending && pending.canvasId === canvasId && Date.now() - pending.at < 15_000) {
      scene3dSync.receive(canvasId, pending.raw);
    }
  },
  getRoom: () => roomCanvasId,
  /** The room's scene arrived (null: the room has none, so this painter's own scene seeds it) */
  receive(canvasId: string, raw: unknown) {
    if (canvasId !== roomCanvasId) {
      early = { canvasId, raw, at: Date.now() };
      return;
    }
    if (raw == null || typeof raw !== 'object') {
      roomHasScene = false;
      lastJson = '';
      onLocalChange();
      return;
    }
    roomHasScene = true;
    if (timer) {
      // A change of ours was about to go out; the room's newer state wins
      clearTimeout(timer);
      timer = null;
    }
    applying = true;
    try {
      scene3dStore.applyShared(canvasId, raw);
      if (scene3dStore.getCanvasId() === canvasId && linkedRulerLens()) {
        const lens = normalizeCameraConfig((raw as { camera?: { lens?: unknown } }).camera?.lens);
        if (lens) RulerManager.getInstance().updateCamera(lens);
      }
    } finally {
      applying = false;
    }
    // What this painter now shows (a locked ruler may keep its own lens): not sent back
    lastJson = current()?.json ?? JSON.stringify(raw);
  },
};
