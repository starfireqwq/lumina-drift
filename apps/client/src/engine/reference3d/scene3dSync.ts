/**
 * Keeps the 3D reference scene the same for everyone in a shared room (server room or P2P room).
 *
 * 3D layers are shared the same way, each with its own scene, and so is the paint on objects
 * (paintRoom.ts). Those go through `Room3DLink`, whose answers tell what became of a change.
 *
 * Only the light part of a scene travels: objects (poses, blocks, where imported models stand), the camera and
 * the light, a few KB. Imported model files never do; a painter with the same file sees the model,
 * others a stand-in box. Each painter keeps their own overlay settings and ruler link. Last writer
 * wins, the same as the room's grid and swatches.
 *
 * The transport (socket or P2P session) is plugged in by SocketContext; this module only decides
 * when to send and how to apply what arrives.
 */
import { normalizeCameraConfig, ROOM_SCENE3D_MAX_CHARS, type CameraPerspectiveConfig, type Room3DAnswer, type Room3DMessage } from '@atelier/shared';
import { RulerManager } from '../RulerManager';
import { mayEditLayer3D, tellLayer3DDenied, loadPaintRoom, room3d, type Room3DLink } from './room3d';
import { SHARED_SCENE3D_MAX_CHARS, sharedScene3D, type Scene3D, type SharedScene3D } from './scene3d';
import { scene3dStore } from './scene3dStore';
import { emitSurfacePaintChange } from './surfacePaintBus';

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
function linkedRulerLens(scene: Scene3D | null): CameraPerspectiveConfig | null {
  const state = RulerManager.getInstance().state;
  if (!scene?.linkRuler || state.perspective.mode !== 'camera') return null;
  return normalizeCameraConfig(state.perspective.camera);
}

/** Each painter saves the paint under a name of their own */
const withoutPaintFiles = <T extends { objects: Scene3D['objects'] }>(scene: T): T =>
  ({ ...scene, objects: scene.objects.map(({ paintTextureId: _own, ...o }) => o) });

function current(): { id: string; shared: SharedScene3D; json: string } | null {
  const id = scene3dStore.getCanvasId();
  if (!id || id !== roomCanvasId) return null;
  const scene = scene3dStore.canvasScene();
  if (!scene) return null;
  const shared = withoutPaintFiles(sharedScene3D(scene, linkedRulerLens(scene) ?? scene.camera.lens));
  return { id, shared, json: JSON.stringify(shared) };
}

/** 3D layers as the room last had them, by the scene they were sent or received as */
const layersInRoom = new Map<string, Scene3D>();
let roomLayers = false;

function sendLayers() {
  const { link } = room3d;
  if (!link || !roomLayers || scene3dStore.getCanvasId() !== link.canvasId) return;
  for (const [layerId, scene] of scene3dStore.openLayers()) {
    const known = layersInRoom.get(layerId);
    // Someone else's layer: looking around in it stays here
    if (known === scene || !mayEditLayer3D(layerId)) continue;
    layersInRoom.set(layerId, scene);
    const { linkRuler: _own, ...rest } = scene;
    const lens = linkedRulerLens(scene) ?? scene.camera.lens;
    const shared = withoutPaintFiles({ ...rest, camera: { ...scene.camera, lens } }) as unknown as Record<string, unknown>;
    const json = JSON.stringify(shared);
    if (json === layerJson.get(layerId) || json.length > ROOM_SCENE3D_MAX_CHARS) continue;
    layerJson.set(layerId, json);
    const msg: Room3DMessage = { t: 'layer', layerId, scene: shared };
    if (link.role === 'host') { link.tell(msg); continue; }
    void link.ask(msg).then((answer) => {
      if (answer && !answer.ok && answer.why === 'denied') { void putBack(link, layerId); return; }
      if (answer?.ok || layerJson.get(layerId) !== json) return;
      // It goes again with the next change, or in a moment
      layersInRoom.delete(layerId);
      layerJson.delete(layerId);
      setTimeout(onLocalChange, 600);
    });
  }
}
const layerJson = new Map<string, string>();

/** Someone else's 3D layer: it goes back to what everyone sees */
async function putBack(link: Room3DLink, layerId: string) {
  const answer = await link.ask({ t: 'hello' });
  const scene = answer?.ok ? answer.layers?.[layerId] : null;
  if (!scene || room3d.link !== link) return;
  tellLayer3DDenied();
  takeLayer(link.canvasId, layerId, scene);
}

function takeLayer(canvasId: string, layerId: string, raw: unknown) {
  scene3dStore.applySharedLayer(canvasId, layerId, raw);
  const scene = scene3dStore.openLayers().get(layerId);
  if (!scene || scene3dStore.getCanvasId() !== canvasId) return;
  layersInRoom.set(layerId, scene);
  const { linkRuler: _own, ...rest } = scene;
  layerJson.set(layerId, JSON.stringify(withoutPaintFiles(rest)));
}

/** Asks the room what it holds, until it answers (an older server never does) */
async function sayHello(link: Room3DLink) {
  for (let tries = 0; tries < 12 && room3d.link === link; tries++) {
    if (scene3dStore.getCanvasId() === link.canvasId) {
      const answer = link.role === 'host' ? { ok: true as const } : await link.ask({ t: 'hello' });
      if (room3d.link !== link) return;
      if (answer?.ok) {
        for (const [layerId, scene] of Object.entries(answer.layers ?? {})) takeLayer(link.canvasId, layerId, scene);
        room3d.paints = new Set(answer.paints ?? []);
        room3d.maxSize = answer.maxSize ?? 4096;
        room3d.live = true;
        roomLayers = true;
        // A direct room starts with what the host has
        if (link.role !== 'server') for (const [layerId, scene] of scene3dStore.openLayers()) layersInRoom.set(layerId, layersInRoom.get(layerId) ?? scene);
        onLocalChange();
        const painted = [scene3dStore.canvasScene(), ...scene3dStore.openLayers().values()].some((s) => s?.objects.some((o) => o.paintTextureId));
        if (room3d.paint) room3d.paint.ready();
        else if (painted && link.role === 'server') void loadPaintRoom(); // It gets ready by itself
        else emitSurfacePaintChange();
        return;
      }
    }
    await new Promise((done) => setTimeout(done, 500 + tries * 500));
  }
}

function flush() {
  timer = null;
  sendLayers();
  if (!sender) return;
  const cur = current();
  if (!cur || cur.json === lastJson || !mayShare(cur.id)) return;
  if (cur.json.length > SHARED_SCENE3D_MAX_CHARS) return;
  lastJson = cur.json;
  lastSentAt = Date.now();
  roomHasScene = true;
  sender(cur.id, cur.shared);
}

/** Someone who never used the 3D panel on this canvas does not push their ruler into the room */
const mayShare = (id: string) => roomHasScene || scene3dStore.forCanvas(id) !== null;

function onLocalChange() {
  if (!sender || applying || timer) return;
  const layers = roomLayers && [...scene3dStore.openLayers()].some(([id, scene]) => layersInRoom.get(id) !== scene);
  if (!layers) {
    const cur = current();
    if (!cur || cur.json === lastJson || !mayShare(cur.id)) return;
  }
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
  setRoom(canvasId: string | null, send: Scene3DSender | null, link: Omit<Room3DLink, 'canvasId'> | null = null) {
    start();
    room3d.link = canvasId && link ? { ...link, canvasId } : null;
    room3d.live = roomLayers = false;
    room3d.maxSize = 4096;
    layersInRoom.clear();
    layerJson.clear();
    if (canvasId) {
      const newRoom = room3d.canvasId !== canvasId;
      room3d.canvasId = canvasId;
      if (newRoom) room3d.paints = new Set();
      room3d.paint?.entered(newRoom);
      if (room3d.link) void sayHello(room3d.link);
    }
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
  /** A canvas that is not shared is open now */
  leave() {
    scene3dSync.setRoom(null, null);
    room3d.canvasId = null;
    room3d.paints = new Set();
  },
  /** Someone else changed a 3D layer or painted on an object */
  receive3D(canvasId: string, msg: Room3DMessage) {
    if (canvasId !== room3d.link?.canvasId) return;
    if (msg.t === 'layer') takeLayer(canvasId, msg.layerId, msg.scene);
    else if (msg.t === 'paint') {
      if (room3d.paint) room3d.paint.receive(msg);
      else { room3d.paints.add(msg.head.objId); emitSurfacePaintChange(); }
    }
  },
  /** Host of a direct room: a member's message, answered for the room */
  async answer3D(msg: Room3DMessage, from: string | null): Promise<Room3DAnswer> {
    const { link } = room3d;
    if (link?.role !== 'host') return { ok: false, why: 'later' };
    if (msg.t === 'layer') {
      takeLayer(link.canvasId, msg.layerId, msg.scene);
      link.tell(msg, from);
      return { ok: true };
    }
    if (msg.t === 'hello') {
      const scenes = [...scene3dStore.openLayers()], painted = [scene3dStore.canvasScene(), ...scenes.map(([, s]) => s)];
      const ids = painted.flatMap((s) => s?.objects.filter((o) => o.paintTextureId).map((o) => o.id) ?? []);
      const { surfacePaint3d, maxSurfaceSize } = await import('./surfacePaint3d');
      for (const s of painted) for (const o of s?.objects ?? []) if (surfacePaint3d.hasPaint(o.id)) ids.push(o.id);
      return {
        ok: true, paints: [...new Set([...ids, ...room3d.paints])], maxSize: maxSurfaceSize(),
        layers: Object.fromEntries(scenes.map(([id, { linkRuler: _own, ...scene }]) => [id, withoutPaintFiles(scene)])),
      };
    }
    return (await loadPaintRoom()).answer(msg, from);
  },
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
      if (scene3dStore.getCanvasId() === canvasId && linkedRulerLens(scene3dStore.canvasScene())) {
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
