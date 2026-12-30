import crypto from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';

/**
 * Local-only Streamable HTTP JSON-RPC 2.0 MCP Server for Lumina Drift Desktop.
 * Security invariants:
 * 1. Binds strictly to 127.0.0.1 (never 0.0.0.0).
 * 2. Rotatable 256-bit Bearer Token checked via crypto.timingSafeEqual.
 * 3. Strict Host allowlist (127.0.0.1:<port> / localhost:<port>) + reject any non-empty Origin
 *    to prevent DNS Rebinding and cross-origin browser CSRF.
 * 4. Read-only by default; write tools require explicit opt-in and delegate to Renderer
 *    PluginCanvasTransaction (single-step undo + ACL + collab-room block + stabilizer immutability).
 * 5. Hard body-size (16 MiB) and concurrency (4) limits.
 */

export interface McpServerStatus {
  running: boolean;
  port: number | null;
  endpointUrl: string | null;
  token: string | null;
  allowWrite: boolean;
  autoStart?: boolean;
  preferredPort?: number;
  persistWrite?: boolean;
  connectionFilePath?: string | null;
  bridgePath?: string | null;
  toolCount?: number;
  requestCount: number;
  activeCalls: number;
}

export type McpCanvasToolExecutor = (
  toolName: string,
  args: Record<string, unknown>,
  allowWrite: boolean,
) => Promise<unknown>;

interface McpToolDescriptor {
  name: string;
  description: string;
  write: boolean;
  inputSchema: Record<string, unknown>;
}

const MCP_PROTOCOL_VERSION = '2025-03-26';
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const MAX_CONCURRENT_CALLS = 4;

const str = { type: 'string' };
const num = { type: 'number' };
const int = { type: 'integer' };
const bool = { type: 'boolean' };
const choice = (...values: string[]) => ({ type: 'string', enum: values });
const unit = { ...num, minimum: 0, maximum: 1 };
const color = { ...str, pattern: '^#[a-fA-F0-9]{6}([a-fA-F0-9]{2})?$' };
const layer = { layerId: str };
const target = { ...layer, respectSelection: { ...bool, default: true } };
const xy = { x: int, y: int };
const rect = { ...xy, width: int, height: int };
const region = (maximum: number) => {
  const side = { ...int, minimum: 1, maximum };
  return { ...xy, width: side, height: side };
};
const points = { type: 'array', items: { type: 'object', properties: { x: num, y: num, pressure: unit }, required: ['x', 'y'] } };
const props = { name: str, opacity: unit, blendMode: str, alphaLocked: bool, clipToBelow: bool, isVisible: bool };
const source = { ...layer, ...xy, source: choice('layer', 'composite') };
const mode = choice('replace', 'add', 'subtract', 'intersect');
const tool = (name: string, write: boolean, description: string, properties: Record<string, unknown> = {}, required: string[] = []): McpToolDescriptor =>
  ({ name, write, description, inputSchema: { type: 'object', properties, required } });

const cleanupRange = (minimum: number, maximum: number, value: number) =>
  ({ ...num, minimum, maximum, default: value });
const cleanupProperties = {
  mode: { ...choice('retrace', 'preserve'), default: 'retrace' },
  outputFormat: { ...choice('vector', 'raster'), default: 'vector', description: 'Preserve mode always outputs raster.' },
  lineWidth: cleanupRange(0.5, 12, 2),
  followOriginalWidth: { ...bool, default: true },
  widthDelta: cleanupRange(-6, 6, 0),
  edgeMode: { ...choice('smooth', 'crisp', 'hard'), default: 'smooth' },
  smoothStrength: cleanupRange(0, 100, 55),
  cornerSensitivity: cleanupRange(0, 100, 65),
  denoiseLevel: cleanupRange(0, 100, 25),
  gapCloseRadius: cleanupRange(0, 16, 4),
  colorMode: { ...choice('black', 'foreground', 'custom', 'preserve'), default: 'black' },
  customColor: { ...str, pattern: '^#[a-fA-F0-9]{6}$', default: '#000000' },
  removeWhiteBg: { ...bool, default: true },
  faintLineBoost: cleanupRange(0, 100, 20),
  threshold: cleanupRange(1, 255, 64),
  auxColorMode: { ...choice('keep', 'remove', 'separate'), default: 'keep' },
  multiStrokeCleanup: { ...choice('off', 'conservative', 'smart'), default: 'smart' },
  mergeRadius: cleanupRange(0, 16, 2),
};
const animationFrame = { ...int, minimum: 0, description: 'Zero-indexed frame.' };
const celHold = { ...int, minimum: 1, maximum: 240 };
const ids = { type: 'array', items: str, minItems: 1 };
const numbering = {
  prefix: str, suffix: str,
  start: { ...int, minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  step: { ...int, minimum: 1, maximum: 100 },
  padDigits: { ...int, minimum: 0, maximum: 4 },
};

const MCP_TOOLS: readonly McpToolDescriptor[] = [
  tool('canvas.capture_preview', false, 'Scaled PNG preview of visible layers or one layer.', { ...layer, maxSide: { ...int, default: 512, maximum: 1024, minimum: 1 } }),
  tool('pixels.sample_color', false, 'Sample straight RGBA and hex. Defaults to composite without layerId.', source, ['x', 'y']),
  tool('pixels.read_region', false, 'Read straight RGBA or PNG as base64.', { ...source, ...region(1024), format: choice('rgba', 'png') }, Object.keys(rect)),
  tool('pixels.write_region', true, 'Write exactly one base64 payload. Defaults to replace at full opacity.', {
    ...target, ...region(2048), rgbaBase64: str, pngBase64: str, blendMode: choice('replace', 'source-over'), opacity: unit,
  }, ['layerId', ...Object.keys(rect)]),
  tool('pixels.fill_rect', true, 'Fill a rectangle with RGBA.', { ...target, ...region(2048), color }, ['layerId', ...Object.keys(rect), 'color']),
  tool('pixels.flood_fill', true, 'Bucket fill using visible layers, or referenceLayerId if provided. Negative expansion contracts.', {
    ...target, ...xy, color, tolerance: { ...int, minimum: 0, maximum: 255, default: 24 },
    gapClosing: { ...int, minimum: 0, maximum: 12, default: 0 }, expandPx: { ...int, minimum: -4, maximum: 8, default: 0 },
    sampleAllLayers: { ...bool, default: true }, referenceLayerId: str, contiguous: { ...bool, default: true },
  }, ['layerId', 'x', 'y', 'color']),
  tool('pixels.draw_stroke', true, 'Pressure-sensitive round stroke or eraser.', {
    ...target, points, color, size: num, hardness: unit, opacity: unit, eraser: bool,
  }, ['layerId', 'points']),
  tool('pixels.draw_shape', true, 'Use a rectangle for rect/ellipse, points for line/polygon.', {
    ...target, ...rect, points, shape: choice('ellipse', 'rect', 'polygon', 'line'), fillColor: color, strokeColor: color, strokeWidth: num,
  }, ['layerId', 'shape']),
  tool('layers.get', false, 'Inspect layer properties.', layer, ['layerId']),
  tool('layers.get_active', false, 'Inspect active layer.'),
  tool('layers.create', true, 'Create a raster layer.', { ...props, parentId: str, aboveLayerId: str, select: bool }),
  tool('layers.update', true, 'Change layer properties.', { ...layer, ...props }, ['layerId']),
  tool('layers.reorder', true, 'Move layer above another layer or to bottom.', { ...layer, aboveLayerId: str, parentId: str }, ['layerId']),
  tool('layers.delete', true, 'Delete layer.', layer, ['layerId']),
  tool('layers.set_active', true, 'Select layer.', layer, ['layerId']),
  tool('layers.clear', true, 'Clear selected pixels or whole layer.', target, ['layerId']),
  tool('layers.duplicate', true, 'Copy raster pixels and properties above original.', { ...layer, name: str }, ['layerId']),
  tool('selection.get_state', false, 'Inspect selection and bounds.'),
  tool('selection.set_rect', true, 'Select rectangle.', { ...rect, mode }, Object.keys(rect)),
  tool('selection.set_ellipse', true, 'Select ellipse.', { ...rect, mode }, Object.keys(rect)),
  tool('selection.set_polygon', true, 'Select polygon.', { points, mode }, ['points']),
  tool('selection.from_layer', true, 'Replace selection with layer alpha.', layer, ['layerId']),
  tool('selection.modify', true, 'Modify current selection.', { action: choice('clear', 'invert', 'expand', 'contract', 'feather'), radius: int }, ['action']),
  tool('brush.get_state', false, 'Read current brush.'),
  tool('brush.set_state', true, 'Update brush settings.', {
    color: str, secondaryColor: str, size: num, minSize: unit, opacity: unit, flow: unit, hardness: unit,
    spacing: num, scatter: num, dabCount: int, roundness: num, tipAngle: num, tiltSize: unit, colorMixing: unit,
    paintAmount: unit, colorStretch: unit, fgBgMix: unit, wetEdgeStrength: unit,
    wetEdgeWidth: num, wetEdgeDarkness: unit, pigmentStrength: unit, chargeDepletion: unit,
    hueJitter: unit, satJitter: unit, valJitter: unit, textureDensity: unit, textureScale: num,
    textureMovement: unit, dualSize: num, dualSpacing: num, dualScatter: num, wetEdges: bool,
    textureInvert: bool, dualBrush: bool, scatterBoth: bool, flipX: bool, flipY: bool,
    mixMode: choice('blend', 'smudge', 'dilute'), textureBlendMode: choice('subtract', 'multiply', 'overlay'),
    dualBlendMode: choice('multiply', 'subtract', 'darken', 'screen', 'overlay'),
    angleMode: choice('direction', 'pen', 'fixed'), dualTipShape: str, tipPlayMode: str, pigmentBlendMode: str,
    tipUrls: { type: 'array', items: str }, colorDynamics: { type: 'object' }, dynamics: { type: 'object' },
  }),
  tool('filters.apply', true, 'Adjust layer. Hue in degrees, other adjustments in percent (-100 to 100), blur radius in pixels.', {
    ...target, kind: choice('hsl', 'brightness_contrast', 'invert', 'grayscale', 'gaussian_blur'),
    hue: num, saturation: num, lightness: num, brightness: num, contrast: num, radius: num,
  }, ['layerId', 'kind']),
  tool('timeline.configure', true, 'Update playback settings.', { fps: num, length: int, loop: bool, rangeStart: int, rangeEnd: int }),
  tool('keyframes.remove', true, 'Remove one keyframe.', { ...layer, frame: int }, ['layerId', 'frame']),
  tool('keyframes.clear', true, 'Clear layer keyframes.', layer, ['layerId']),
  tool('history.undo', true, 'Request workspace undo.'),
  tool('history.redo', true, 'Request workspace redo.'),
  {
    name: 'canvas.get_info',
    description: 'Read dimensions, DPI, tile size, active layer, layer count, selection status, and createdAt and updatedAt timestamps when available.',
    write: false,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'layers.list',
    description: 'List all layers in the active local canvas.',
    write: false,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'pixels.get_bounds',
    description: 'Get non-empty pixel bounding box of a layer.',
    write: false,
    inputSchema: {
      type: 'object',
      properties: { layerId: { type: 'string' } },
      required: ['layerId'],
    },
  },

  {
    name: 'timeline.get_state',
    description: 'Read animation timeline FPS, frame length, current frame, and tracks.',
    write: false,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'keyframes.list',
    description: 'List animation keyframes for a layer.',
    write: false,
    inputSchema: {
      type: 'object',
      properties: { layerId: { type: 'string' } },
      required: ['layerId'],
    },
  },
  {
    name: 'timeline.set_frame',
    description: 'Seek active animation timeline frame.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: { frame: { type: 'integer' } },
      required: ['frame'],
    },
  },
  {
    name: 'keyframes.set',
    description: 'Set a keyframe on a permitted layer (single-step undo).',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        layerId: { type: 'string' },
        frame: { type: 'integer' },
        x: { type: 'number' },
        y: { type: 'number' },
        opacity: { type: 'number' },
      },
      required: ['layerId', 'frame'],
    },
  },
  {
    name: 'scene3d.get_state',
    description: 'Read current 3D scene objects, camera, lighting (cel shading, sharpness, ambient), overlay, and 3D keyframes.',
    write: false,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'scene3d.set_light',
    description: 'Update 3D directional light, cel shading (smooth/cel2/cel3), sharpness, threshold, outline, or ambient light settings.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        azimuth: { type: 'number' },
        elevation: { type: 'number' },
        intensity: { type: 'number' },
        color: { type: 'string' },
        shadows: { type: 'boolean' },
        receiveLight: { type: 'boolean' },
        shading: { type: 'string', enum: ['smooth', 'cel2', 'cel3'] },
        sharpness: { type: 'number' },
        celThreshold: { type: 'number' },
        shadowColor: { type: 'string' },
        outlineEnabled: { type: 'boolean' },
        outlineWidth: { type: 'number' },
        ambientMode: { type: 'string', enum: ['color', 'preset', 'image'] },
        ambientColor: { type: 'string' },
        ambientIntensity: { type: 'number' },
        ambientPreset: { type: 'string', enum: ['studio', 'warmSun', 'coolNight', 'metallicStudio'] },
      },
    },
  },
  {
    name: 'scene3d.add_object',
    description: 'Add a built-in 3D object (mannequin, folded_card, flat_card, mug, sphere, box, etc.) and enable canvas overlay.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['mannequin', 'prop'] },
        prop: { type: 'string' },
        name: { type: 'string' },
        color: { type: 'string' },
      },
    },
  },
  {
    name: 'scene3d.set_keyframe',
    description: 'Capture or update a 3D keyframe at the specified timeline frame.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        frame: { type: 'integer' },
        easing: { type: 'string', enum: ['linear', 'easeIn', 'easeOut', 'easeInOut', 'hold'] },
      },
      required: ['frame'],
    },
  },
  {
    name: 'scene3d.snap_to_surface',
    description: 'Snap a 3D object flush onto either the horizon floor (Y=0) or any underlying 3D building/table surface.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        objectId: { type: 'string' },
      },
    },
  },
  {
    name: 'materials.list',
    description: 'List folders, tags, and items in the Material Library (images, textures, brushes, gradients, 3D objects, poses, panoramas).',
    write: false,
    inputSchema: {
      type: 'object',
      properties: {
        folderId: { type: 'string' },
        search: { type: 'string' },
      },
    },
  },
  {
    name: 'material_brush.get_state',
    description: 'Read plain-language PBR material brush configuration (metallic sheen, smoothness, bump relief, foil grain, presets).',
    write: false,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'material_brush.set_preset',
    description: 'Apply a material brush preset (matte, gold_foil, glossy_silver, lacquer, brushed_metal, emboss) or tweak PBR parameters.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        presetId: { type: 'string', enum: ['matte', 'gold_foil', 'glossy_silver', 'lacquer', 'brushed_metal', 'emboss'] },
        enabled: { type: 'boolean' },
        preview2D: { type: 'boolean' },
        metallic: { type: 'number' },
        smoothness: { type: 'number' },
        bump: { type: 'number' },
        foilGrain: { type: 'number' },
      },
    },
  },
  tool('layers.sketch_cleanup', true, 'Clean line art from a layer into a new layer. Defaults to the active layer.', {
    ...cleanupProperties, ...layer, name: str, scope: { ...choice('layer', 'selection'), default: 'layer' },
  }),
  tool('animation.sketch_cleanup_folder', true, 'Clean drawings in an animation folder into a new folder, preserving cel timing and references.', {
    ...cleanupProperties, folderId: str, startFrame: animationFrame,
    endFrame: { ...animationFrame, description: 'Inclusive zero-indexed end frame.' },
    celIds: ids, temporalStabilize: { ...bool, default: true }, suffix: str,
  }, ['folderId']),
  tool('animation.convert_layers_to_folder', true, 'Convert layers into an animation folder or insert them into an existing folder.', {
    layerIds: ids, order: { ...choice('bottomToTop', 'topToBottom', 'nameAsc', 'nameDesc'), default: 'bottomToTop' },
    hold: { ...celHold, default: 1 }, renameMode: { ...choice('keep', 'sequential'), default: 'keep' },
    ...numbering, copyInsteadOfMove: { ...bool, default: false }, folderName: str, destinationFolderId: str,
    startFrame: { ...animationFrame, default: 0 },
  }, ['layerIds']),
  tool('animation.assign_cel', true, 'Assign, duplicate, or unassign a cel. Assign and duplicate require a frame.', {
    folderId: str, action: { ...choice('assign', 'duplicate', 'unassign'), default: 'assign' },
    celId: str, entryId: { ...str, description: 'Timeline entry ID. Use it to identify the entry to unassign.' },
    frame: animationFrame, hold: celHold,
  }, ['folderId']),
  tool('animation.batch_rename_cels', true, 'Rename or reorder multiple cels.', {
    folderId: str, celIds: ids, orderBasis: choice('keep', 'timeline', 'bottomToTop', 'topToBottom', 'nameAsc', 'nameDesc', 'reverse'),
    applyOrderToStack: { ...bool, default: true }, renameMode: { ...choice('keep', 'sequential', 'findReplace'), default: 'sequential' },
    ...numbering, find: str, replace: str,
  }),
  tool('animation.convert_cel_type', true, 'Convert between group and single-layer cels. Defaults to switching to the other type.', {
    ...layer, targetType: choice('group', 'single'),
  }, ['layerId']),
  {
    name: 'animation.inbetween',
    description: 'Generate one or more automatic in-between line-art frames between two keyframe layers (single-step undo).',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        fromLayerId: { type: 'string' },
        toLayerId: { type: 'string' },
        targetLayerId: { type: 'string' },
        t: { type: 'number' },
        steps: { type: 'integer' },
        gapClosing: { type: 'number' },
        namePrefix: { type: 'string' },
        outputFormat: { ...choice('raster', 'vector'), default: 'raster' },
      },
      required: ['fromLayerId', 'toLayerId'],
    },
  },
  {
    name: 'animation.auto_color',
    description: 'Automatically transfer closed-region colors from a colored reference frame onto one or more target line-art layers with leak protection (single-step undo).',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        referenceLineLayerId: { type: 'string' },
        referenceColorLayerId: { type: 'string' },
        targetLineLayerIds: { type: 'array', items: { type: 'string' } },
        targetColorLayerIds: { type: 'array', items: { type: 'string' } },
        gapClosing: { type: 'number' },
        namePrefix: { type: 'string' },
      },
      required: ['referenceLineLayerId', 'referenceColorLayerId', 'targetLineLayerIds'],
    },
  },
  {
    name: 'animation.create_folder',
    description: 'Create an animation folder with initial cel layers on the timeline.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        celCount: { type: 'integer' },
      },
    },
  },
  {
    name: 'animation.add_cel',
    description: 'Add a new drawable cel layer inside an existing animation folder.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        folderId: { type: 'string' },
        name: { type: 'string' },
        frame: { type: 'integer' },
        hold: { type: 'integer' },
      },
      required: ['folderId'],
    },
  },
  {
    name: 'camera.get_state',
    description: 'Read the active 2D animation camera frame, transform, and keyframes.',
    write: false,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'camera.set',
    description: 'Create or update the 2D animation camera frame dimensions, position, scale, rotation, or keyframe.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean' },
        width: { type: 'number' },
        height: { type: 'number' },
        x: { type: 'number' },
        y: { type: 'number' },
        scale: { type: 'number' },
        rotation: { type: 'number' },
        frame: { type: 'integer' },
      },
    },
  },
  {
    name: 'layers.set_effects',
    description: 'Configure layer style effects including 2D foil, border stroke, drop shadow, and glow.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        layerId: { type: 'string' },
        enabled: { type: 'boolean' },
        effects: { type: 'object' },
      },
      required: ['layerId'],
    },
  },
];

function timingSafeTokenEquals(actual: string, expected: string): boolean {
  const a = Buffer.from(actual, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}

function containsStabilizer(value: unknown): boolean {
  return !!value && typeof value === 'object' && ('stabilizerLevel' in value || 'stabilizer' in value ||
    'stabilizerMode' in value || Object.values(value).some(containsStabilizer));
}

export class LocalMcpServer {
  private server: http.Server | null = null;
  private port: number | null = null;
  private token: string | null = null;
  private allowWrite = false;
  private requestCount = 0;
  private activeCalls = 0;
  private readonly executor: McpCanvasToolExecutor;

  constructor(executor: McpCanvasToolExecutor) {
    this.executor = executor;
  }

  getStatus(): McpServerStatus {
    return {
      running: Boolean(this.server && this.port !== null),
      port: this.port,
      endpointUrl: this.port !== null ? `http://127.0.0.1:${this.port}/mcp` : null,
      token: this.token,
      toolCount: MCP_TOOLS.filter(t => this.allowWrite || !t.write).length,
      allowWrite: this.allowWrite,
      requestCount: this.requestCount,
      activeCalls: this.activeCalls,
    };
  }

  setAllowWrite(allowWrite: boolean): McpServerStatus {
    this.allowWrite = allowWrite === true;
    return this.getStatus();
  }

  rotateToken(): McpServerStatus {
    if (this.server) {
      this.token = crypto.randomBytes(32).toString('hex');
    }
    return this.getStatus();
  }

  async start(options?: { port?: number; allowWrite?: boolean; token?: string }): Promise<McpServerStatus> {
    if (this.server) {
      if (options?.allowWrite !== undefined) this.allowWrite = options.allowWrite === true;
      return this.getStatus();
    }

    const requestedPort =
      typeof options?.port === 'number' && Number.isInteger(options.port) && options.port >= 1024 && options.port <= 65535
        ? options.port
        : 0;

    this.allowWrite = options?.allowWrite === true;
    this.token = typeof options?.token === 'string' && /^[a-f0-9]{32,}$/i.test(options.token)
      ? options.token : crypto.randomBytes(32).toString('hex');
    this.requestCount = 0;
    this.activeCalls = 0;

    const srv = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    const listen = (port: number) => new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => { srv.off('listening', onReady); reject(err); };
      const onReady = () => { srv.off('error', onError); resolve(); };
      srv.once('error', onError);
      srv.once('listening', onReady);
      srv.listen(port, '127.0.0.1');
    });
    try {
      await listen(requestedPort);
    } catch (error) {
      if (!requestedPort || (error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
      await listen(0);
    }

    const address = srv.address();
    if (!address || typeof address === 'string') {
      srv.close();
      throw new Error('Failed to bind local MCP server port.');
    }

    this.server = srv;
    this.port = address.port;
    return this.getStatus();
  }

  async stop(): Promise<McpServerStatus> {
    const srv = this.server;
    this.server = null;
    this.port = null;
    this.token = null;
    this.allowWrite = false;
    this.activeCalls = 0;
    if (srv) {
      await new Promise<void>((resolve) => {
        srv.close(() => resolve());
      });
    }
    return this.getStatus();
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.port || !this.token) {
      sendJson(res, 503, { error: 'MCP server is stopped.' });
      return;
    }

    // 1. Strict Host header check (DNS Rebinding guard)
    const rawHost = Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host;
    const allowedHosts = new Set([
      `127.0.0.1:${this.port}`,
      `localhost:${this.port}`,
      `[::1]:${this.port}`,
    ]);
    if (!rawHost || !allowedHosts.has(rawHost.trim().toLowerCase())) {
      sendJson(res, 403, { error: 'Forbidden: invalid Host header.' });
      return;
    }

    // 2. Reject any cross-origin browser requests (CSRF guard)
    const rawOrigin = Array.isArray(req.headers.origin) ? req.headers.origin[0] : req.headers.origin;
    if (rawOrigin && rawOrigin.trim().length > 0) {
      sendJson(res, 403, { error: 'Forbidden: cross-origin browser requests are not allowed.' });
      return;
    }

    // 3. Path & method check
    if (req.url !== '/mcp' && req.url !== '/mcp/') {
      sendJson(res, 404, { error: 'Not Found' });
      return;
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Method Not Allowed' });
      return;
    }

    // 4. Timing-safe Bearer Token authentication
    const rawAuth = Array.isArray(req.headers.authorization)
      ? req.headers.authorization[0]
      : req.headers.authorization;
    if (!rawAuth || !rawAuth.startsWith('Bearer ')) {
      sendJson(res, 401, { error: 'Unauthorized: missing Bearer token.' });
      return;
    }
    const providedToken = rawAuth.slice('Bearer '.length).trim();
    if (!timingSafeTokenEquals(providedToken, this.token)) {
      sendJson(res, 401, { error: 'Unauthorized: invalid Bearer token.' });
      return;
    }

    // 5. Concurrency cap
    if (this.activeCalls >= MAX_CONCURRENT_CALLS) {
      sendJson(res, 429, { error: 'Too many concurrent MCP calls.' });
      return;
    }

    // 6. Body read with hard size limit
    if (Number(req.headers['content-length']) > MAX_BODY_BYTES) {
      res.setHeader('Connection', 'close');
      sendJson(res, 413, { error: 'Request payload exceeds 16 MiB limit.' });
      return;
    }
    let rawBody: string;
    try {
      rawBody = await new Promise<string>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let total = 0;
        req.on('data', (chunk: Buffer) => {
          total += chunk.byteLength;
          if (total > MAX_BODY_BYTES) {
            reject(new Error('PAYLOAD_TOO_LARGE'));
            chunks.length = 0;
            return;
          }
          chunks.push(chunk);
        });
        req.on('end', () => { if (total <= MAX_BODY_BYTES) resolve(Buffer.concat(chunks).toString('utf8')); });
        req.on('error', reject);
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE') {
        sendJson(res, 413, { error: 'Request payload exceeds 16 MiB limit.' });
        return;
      }
      sendJson(res, 400, { error: 'Failed to read request body.' });
      return;
    }

    // A slow upload can outlive a token rotation or server stop.
    if (!this.token || !timingSafeTokenEquals(providedToken, this.token)) {
      sendJson(res, 401, { error: 'Unauthorized: credentials changed.' });
      return;
    }
    let message: { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
    try {
      message = JSON.parse(rawBody);
    } catch {
      sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }

    if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      sendJson(res, 400, {
        jsonrpc: '2.0',
        id: message?.id ?? null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request.' },
      });
      return;
    }

    if (this.activeCalls >= MAX_CONCURRENT_CALLS) {
      sendJson(res, 429, { error: 'Too many concurrent MCP calls.' });
      return;
    }
    this.requestCount += 1;
    this.activeCalls += 1;
    try {
      const result = await this.dispatchJsonRpc(message.method, message.params);
      sendJson(res, 200, { jsonrpc: '2.0', id: message.id ?? null, result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'MCP execution failed.';
      const code = msg.includes('read-only') || msg.includes('collaborative') ? -32001 : -32603;
      sendJson(res, 200, {
        jsonrpc: '2.0',
        id: message.id ?? null,
        error: { code, message: msg },
      });
    } finally {
      this.activeCalls = Math.max(0, this.activeCalls - 1);
    }
  }

  private async dispatchJsonRpc(method: string, params: unknown): Promise<unknown> {
    if (method === 'initialize') {
      return {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: {
          name: 'lumina-drift-local-mcp',
          version: '3.0.0',
        },
      };
    }

    if (method === 'ping') {
      return {};
    }

    if (method === 'tools/list') {
      const visible = MCP_TOOLS.filter((t) => this.allowWrite || !t.write).map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      }));
      return { tools: visible };
    }

    if (method === 'tools/call') {
      const obj = (params && typeof params === 'object' ? params : {}) as {
        name?: unknown;
        arguments?: unknown;
      };
      if (typeof obj.name !== 'string' || !obj.name.trim()) {
        throw new Error('tools/call requires a valid tool name.');
      }
      const descriptor = MCP_TOOLS.find((t) => t.name === obj.name);
      if (!descriptor) {
        throw new Error(`Unknown MCP tool: ${obj.name}`);
      }
      if (descriptor.write && !this.allowWrite) {
        throw new Error(`MCP server is in read-only mode; write tool "${descriptor.name}" is blocked.`);
      }
      const args = (obj.arguments && typeof obj.arguments === 'object' && !Array.isArray(obj.arguments)
        ? obj.arguments
        : {}) as Record<string, unknown>;
      if (containsStabilizer(args)) {
        throw new Error('Stabilizer settings cannot be modified via MCP.');
      }
      const data = await this.executor(descriptor.name, args, this.allowWrite);
      if (descriptor.name === 'canvas.capture_preview' && data && typeof data === 'object' &&
          'pngBase64' in data && typeof data.pngBase64 === 'string') {
        return { content: [{ type: 'image', data: data.pngBase64, mimeType: 'image/png' }], structuredContent: data };
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(data ?? null) }],
        structuredContent: data && typeof data === 'object' && !Array.isArray(data) ? data : { result: data ?? null },
      };
    }

    throw new Error(`Unsupported MCP JSON-RPC method: ${method}`);
  }
}
