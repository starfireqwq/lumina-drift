import { tiledBucketFill } from '../engine/tiledBucketFill';
import { tiledGapClosedFill } from '../engine/tiledGapClosingFill';
import { applyGaussianBlur, contractSelectionMask, expandSelectionMask, floodFillMagicWand, hslToRgb, normalizeLayerEffectsMeta, rgbToHsl, type LayerEffectsMeta, type VectorStroke } from '@atelier/shared';
import { TweenSession, type NewStroke } from '../engine/inbetweenJob';
import { rasterizeCleanStrokes } from '../engine/cleanLineCore';
import { defaultCleanupParams, SketchCleanupPipeline, type CleanStroke, type SketchCleanupParams } from '../engine/sketchCleanup';
import { premultipliedToStraight, straightToPremultiplied } from '../utils/premultiply';
import { guessColors, segmentLines, SURE_ENOUGH, type ColoredFrame } from '../engine/regionColor';
import { bucketMask } from '../engine/rasterToolPixels';
import {
  PLUGIN_LIMITS,
  type PluginBridgeToolDeclaration,
  type PluginManifestModern,
} from './pluginApi';
import type { PluginCanvasTransaction } from './pluginCanvasBridge';
import type { PluginRpcHandler } from './pluginRpc';
import {
  assertMcpToolAllowed,
  assertNoStabilizerMutation,
  evaluateV3RuntimePolicy,
  validateBridgeArgValue,
  validateBridgeFlatFileName,
  type V3RuntimeEnvironment,
  type V3RuntimePolicyDecision,
} from './pluginV3Policy';
import { scene3dStore } from '../engine/reference3d/scene3dStore';
import {
  PROP_KINDS,
  createMannequin,
  createProp,
  type AmbientPresetId,
  type PropKind,
  type Scene3DKeyframe,
  type ShadingStyle,
} from '../engine/reference3d/scene3d';
import { captureScene3DKeyframe, upsertScene3DKeyframe } from '../engine/reference3d/scene3dKeyframes';
import { snapSceneObjectToSurface } from '../components/reference3d/pictureHost';
import { filterMaterialItems, materialLibraryStore } from '../services/materialLibrary';
import { MATERIAL_BRUSH_PRESETS, materialBrushStore, type MaterialBrushPresetId } from '../engine/materialBrush';

export interface TrustedBridgeToolProfileView {
  id: string;
  label: string;
  executablePath: string;
  sha256: string;
  argTemplate: string[];
  expectsOutputFile: boolean;
  timeoutMs: number;
  createdAt: number;
}

export interface TrustedMcpClientProfileView {
  id: string;
  label: string;
  endpointUrl: string;
  hasToken: boolean;
  createdAt: number;
}

export interface McpServerStatusView {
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

export interface DesktopPluginV3Api {
  listProfiles(): Promise<{
    tools: TrustedBridgeToolProfileView[];
    mcpClients: TrustedMcpClientProfileView[];
  }>;
  pickExecutable(): Promise<{
    canceled: boolean;
    executablePath?: string;
    sha256?: string;
    error?: string;
  }>;
  saveToolProfile(input: {
    id: string;
    label: string;
    executablePath: string;
    argTemplate?: string[];
    expectsOutputFile?: boolean;
    timeoutMs?: number;
  }): Promise<TrustedBridgeToolProfileView>;
  removeToolProfile(id: string): Promise<boolean>;
  invokeTool(req: {
    runId?: string;
    toolId: string;
    args?: Record<string, unknown>;
    stdinText?: string;
    inputFileName?: string;
    inputBytes?: Uint8Array;
    outputFileName?: string;
    timeoutMs?: number;
  }): Promise<{
    ok: boolean;
    runId: string;
    exitCode?: number | null;
    stdout?: string;
    stderr?: string;
    outputBytes?: Uint8Array;
    durationMs: number;
    error?: string;
  }>;
  abortRun(runId: string): Promise<boolean>;
  killAll(): Promise<{ stoppedRuns: number; mcpStopped: boolean }>;
  mcpServer: {
    getStatus(): Promise<McpServerStatusView | null>;
    start(options?: { port?: number; allowWrite?: boolean }): Promise<McpServerStatusView>;
    stop(): Promise<McpServerStatusView | null>;
    setConfig(config: { autoStart?: boolean; preferredPort?: number; persistWrite?: boolean }): Promise<McpServerStatusView>;
    setAllowWrite(allowWrite: boolean): Promise<McpServerStatusView | null>;
    rotateToken(): Promise<McpServerStatusView | null>;
    onCanvasRequest(
      callback: (payload: {
        requestId: string;
        toolName: string;
        args: Record<string, unknown>;
        allowWrite: boolean;
      }) => void,
    ): () => void;
    sendCanvasResponse(payload: { requestId: string; ok: boolean; result?: unknown; error?: string }): void;
  };
  mcpClient: {
    saveProfile(input: {
      id: string;
      label: string;
      endpointUrl: string;
      bearerToken?: string;
    }): Promise<TrustedMcpClientProfileView>;
    removeProfile(id: string): Promise<boolean>;
    call(payload: {
      serverId: string;
      method: string;
      params?: unknown;
      timeoutMs?: number;
    }): Promise<{ ok: boolean; result?: unknown; error?: string }>;
  };
}

export function getDesktopPluginV3(): DesktopPluginV3Api | null {
  if (typeof window === 'undefined') return null;
  const desktop = (window as unknown as { atelierDesktop?: { isElectron?: boolean; pluginV3?: DesktopPluginV3Api } })
    .atelierDesktop;
  if (!desktop?.isElectron || !desktop.pluginV3) return null;
  return desktop.pluginV3;
}

export function detectV3RuntimeEnvironment(
  isCollaborativeRoom: boolean,
  hasActiveCanvas = true,
): V3RuntimeEnvironment {
  const isElectron = Boolean(getDesktopPluginV3());
  let isMobile = false;
  if (typeof window !== 'undefined') {
    const mobileHost = Boolean((window as unknown as { atelierMobile?: { isAndroid?: boolean } }).atelierMobile?.isAndroid);
    const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    isMobile = mobileHost || (!isElectron && coarse && window.innerWidth <= 900);
  }
  return {
    isElectron,
    isMobile,
    isCollaborativeRoom,
    hasActiveCanvas,
  };
}

export function checkV3RuntimePolicy(
  isCollaborativeRoom: boolean,
  hasActiveCanvas = true,
): V3RuntimePolicyDecision {
  return evaluateV3RuntimePolicy(detectV3RuntimeEnvironment(isCollaborativeRoom, hasActiveCanvas));
}

export type V3ConsentDecision = 'deny' | 'once' | 'session';

export interface V3ConsentRequest {
  id: string;
  kind: 'bridge:local' | 'mcp:client';
  pluginId: string;
  pluginName: string;
  targetId: string;
  targetSummary: string;
  detailLines: string[];
}

type V3ConsentRequester = (req: V3ConsentRequest) => Promise<V3ConsentDecision>;

let consentRequester: V3ConsentRequester | null = null;
const sessionGrants = new Map<string, Set<string>>();
let activeBridgeRuns = 0;
let mcpServerRunning = false;
const activityListeners = new Set<() => void>();

function notifyActivity(): void {
  for (const listener of activityListeners) listener();
}

export function subscribeV3Activity(listener: () => void): () => void {
  activityListeners.add(listener);
  return () => {
    activityListeners.delete(listener);
  };
}

export function getV3ActivitySnapshot(): { activeBridgeRuns: number; mcpServerRunning: boolean } {
  return { activeBridgeRuns, mcpServerRunning };
}

export function setV3McpServerRunningHint(running: boolean): void {
  if (mcpServerRunning !== running) {
    mcpServerRunning = running;
    notifyActivity();
  }
}

export function setV3ConsentRequester(requester: V3ConsentRequester | null): void {
  consentRequester = requester;
}

export function revokePluginV3Consent(pluginId?: string): void {
  if (pluginId) {
    sessionGrants.delete(pluginId);
  } else {
    sessionGrants.clear();
  }
}

export async function killAllPluginV3Bridges(): Promise<{ stoppedRuns: number; mcpStopped: boolean }> {
  revokePluginV3Consent();
  const api = getDesktopPluginV3();
  if (!api) {
    activeBridgeRuns = 0;
    mcpServerRunning = false;
    notifyActivity();
    return { stoppedRuns: 0, mcpStopped: false };
  }
  const result = await api.killAll();
  activeBridgeRuns = 0;
  mcpServerRunning = false;
  notifyActivity();
  return result;
}

async function requestV3Consent(req: Omit<V3ConsentRequest, 'id'>, scopeKey: string): Promise<boolean> {
  const granted = sessionGrants.get(req.pluginId);
  if (granted?.has(scopeKey)) return true;
  if (!consentRequester) {
    // Fail-closed: never run external tools or MCP without explicit user confirmation UI
    return false;
  }
  const decision = await consentRequester({
    ...req,
    id: `consent-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  });
  if (decision === 'session') {
    let set = sessionGrants.get(req.pluginId);
    if (!set) {
      set = new Set<string>();
      sessionGrants.set(req.pluginId, set);
    }
    set.add(scopeKey);
    return true;
  }
  return decision === 'once';
}

function summarizePayload(args: Record<string, unknown>, inputByteLength: number, stdinText?: string): string[] {
  const lines: string[] = [];
  const entries = Object.entries(args);
  if (entries.length > 0) {
    const preview = entries
      .slice(0, 6)
      .map(([k, v]) => `${k}=${String(v).slice(0, 48)}`)
      .join(', ');
    lines.push(`Args: ${preview}${entries.length > 6 ? ' …' : ''}`);
  }
  if (stdinText) {
    lines.push(`Stdin: ${stdinText.length} chars`);
  }
  if (inputByteLength > 0) {
    lines.push(`Binary input: ${(inputByteLength / 1024).toFixed(1)} KiB`);
  }
  if (lines.length === 0) lines.push('No extra arguments or payload.');
  return lines;
}

export function createPluginV3RpcHandler(options: {
  manifest: PluginManifestModern;
  isCollaborativeRoom: boolean;
  signal?: AbortSignal;
}): PluginRpcHandler {
  const { manifest, isCollaborativeRoom, signal } = options;

  return async (method, params, buffer) => {
    const policy = checkV3RuntimePolicy(isCollaborativeRoom, true);
    if (!policy.allowed) {
      throw new Error(policy.message || 'Plugin API v3.0 is unavailable in this environment.');
    }
    const desktop = getDesktopPluginV3();
    if (!desktop) {
      throw new Error('Desktop v3 bridge IPC is unavailable.');
    }

    const obj = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;

    if (method === 'bridge.listTools') {
      const profiles = await desktop.listProfiles();
      const declared = manifest.apiVersion === 3 ? (manifest.bridgeTools ?? []) : [];
      const declaredIds = new Set(declared.map((t) => t.id));
      const tools = profiles.tools
        .filter((p) => declaredIds.size === 0 || declaredIds.has(p.id))
        .map((p) => ({
          id: p.id,
          label: p.label,
          expectsOutputFile: p.expectsOutputFile,
          timeoutMs: p.timeoutMs,
        }));
      return { result: tools };
    }

    if (method === 'bridge.invoke') {
      const toolId = typeof obj.toolId === 'string' ? obj.toolId.trim() : '';
      if (!toolId) throw new Error('bridge.invoke requires a toolId.');

      let toolDecl: PluginBridgeToolDeclaration | undefined;
      if (manifest.apiVersion === 3 && manifest.bridgeTools && manifest.bridgeTools.length > 0) {
        toolDecl = manifest.bridgeTools.find((t) => t.id === toolId);
        if (!toolDecl) {
          throw new Error(`Bridge tool "${toolId}" is not declared in this plugin manifest.`);
        }
      }

      const rawArgs = (obj.args && typeof obj.args === 'object' && !Array.isArray(obj.args)
        ? obj.args
        : {}) as Record<string, unknown>;

      // Pre-validate every argument in renderer before showing consent or crossing IPC
      if (toolDecl?.args) {
        const specMap = new Map(toolDecl.args.map((s) => [s.key, s]));
        for (const key of Object.keys(rawArgs)) {
          if (!specMap.has(key)) throw new Error(`Undeclared bridge argument "${key}".`);
        }
        for (const spec of toolDecl.args) {
          validateBridgeArgValue(spec.key, rawArgs[spec.key], spec);
        }
      } else {
        for (const [key, val] of Object.entries(rawArgs)) {
          validateBridgeArgValue(key, val);
        }
      }

      const inputFileName = obj.inputFileName !== undefined
        ? validateBridgeFlatFileName(obj.inputFileName)
        : undefined;
      const outputFileName = obj.outputFileName !== undefined
        ? validateBridgeFlatFileName(obj.outputFileName)
        : undefined;
      const stdinText = typeof obj.stdinText === 'string' ? obj.stdinText : undefined;
      const inputBytes = buffer ? new Uint8Array(buffer) : undefined;
      if (inputBytes && inputBytes.byteLength > PLUGIN_LIMITS.maxBridgeInputBytes) {
        throw new Error('Bridge input exceeds maximum size limit.');
      }

      const profiles = await desktop.listProfiles();
      const profile = profiles.tools.find((p) => p.id === toolId);
      if (!profile) {
        throw new Error(`Local tool "${toolId}" is not bound in Desktop Bridge settings.`);
      }

      const approved = await requestV3Consent(
        {
          kind: 'bridge:local',
          pluginId: manifest.id,
          pluginName: manifest.name,
          targetId: profile.id,
          targetSummary: `${profile.label} (${profile.executablePath})`,
          detailLines: [
            `SHA-256: ${profile.sha256.slice(0, 16)}…`,
            ...summarizePayload(rawArgs, inputBytes?.byteLength ?? 0, stdinText),
          ],
        },
        `bridge:${profile.id}:${profile.sha256}`,
      );
      if (!approved) {
        throw new Error('User denied external local tool execution.');
      }

      const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const onAbort = () => {
        void desktop.abortRun(runId);
      };
      if (signal?.aborted) {
        throw new Error('Plugin execution aborted.');
      }
      signal?.addEventListener('abort', onAbort, { once: true });

      activeBridgeRuns += 1;
      notifyActivity();
      try {
        const res = await desktop.invokeTool({
          runId,
          toolId: profile.id,
          args: rawArgs,
          ...(stdinText !== undefined ? { stdinText } : {}),
          ...(inputFileName ? { inputFileName } : {}),
          ...(inputBytes ? { inputBytes } : {}),
          ...(outputFileName ? { outputFileName } : {}),
          ...(typeof obj.timeoutMs === 'number' ? { timeoutMs: obj.timeoutMs } : {}),
        });
        if (!res.ok) {
          throw new Error(res.error || 'Local tool execution failed.');
        }
        const outBuf = res.outputBytes
          ? res.outputBytes.slice().buffer
          : undefined;
        return {
          result: {
            exitCode: res.exitCode ?? 0,
            stdout: res.stdout ?? '',
            stderr: res.stderr ?? '',
            durationMs: res.durationMs,
          },
          ...(outBuf ? { buffer: outBuf } : {}),
        };
      } finally {
        signal?.removeEventListener('abort', onAbort);
        activeBridgeRuns = Math.max(0, activeBridgeRuns - 1);
        notifyActivity();
      }
    }

    if (method === 'mcp.serverStatus') {
      const status = await desktop.mcpServer.getStatus();
      // Never leak Bearer token back into QuickJS plugin sandbox
      return {
        result: status
          ? {
              running: status.running,
              port: status.port,
              endpointUrl: status.endpointUrl,
              allowWrite: status.allowWrite,
            }
          : { running: false, port: null, endpointUrl: null, allowWrite: false },
      };
    }

    if (method === 'mcp.listServers') {
      const profiles = await desktop.listProfiles();
      return {
        result: profiles.mcpClients.map((c) => ({
          id: c.id,
          label: c.label,
          endpointUrl: c.endpointUrl,
        })),
      };
    }

    if (method === 'mcp.listTools') {
      const serverId = typeof obj.serverId === 'string' ? obj.serverId.trim() : '';
      if (!serverId) throw new Error('mcp.listTools requires serverId.');
      const res = await desktop.mcpClient.call({ serverId, method: 'tools/list', params: {} });
      if (!res.ok) throw new Error(res.error || 'Failed to list MCP tools.');
      return { result: res.result };
    }

    if (method === 'mcp.callTool') {
      const serverId = typeof obj.serverId === 'string' ? obj.serverId.trim() : '';
      const toolName = typeof obj.name === 'string' ? obj.name.trim() : '';
      if (!serverId || !toolName) {
        throw new Error('mcp.callTool requires serverId and name.');
      }
      const args = (obj.arguments && typeof obj.arguments === 'object' && !Array.isArray(obj.arguments)
        ? obj.arguments
        : {}) as Record<string, unknown>;
      assertNoStabilizerMutation(args);

      const profiles = await desktop.listProfiles();
      const server = profiles.mcpClients.find((c) => c.id === serverId);
      if (!server) {
        throw new Error(`Local MCP server "${serverId}" is not registered.`);
      }

      const approved = await requestV3Consent(
        {
          kind: 'mcp:client',
          pluginId: manifest.id,
          pluginName: manifest.name,
          targetId: `${server.id}:${toolName}`,
          targetSummary: `${server.label} (${server.endpointUrl}) · ${toolName}`,
          detailLines: summarizePayload(args, 0),
        },
        `mcp:${server.id}:${toolName}`,
      );
      if (!approved) {
        throw new Error('User denied local MCP tool call.');
      }

      activeBridgeRuns += 1;
      notifyActivity();
      try {
        const res = await desktop.mcpClient.call({
          serverId: server.id,
          method: 'tools/call',
          params: { name: toolName, arguments: args },
        });
        if (!res.ok) throw new Error(res.error || 'Local MCP tool call failed.');
        return { result: res.result };
      } finally {
        activeBridgeRuns = Math.max(0, activeBridgeRuns - 1);
        notifyActivity();
      }
    }

    throw new Error(`Unsupported v3 RPC method: ${method}`);
  };
}

function parseHexRgba(color: string): [number, number, number, number] {
  const m = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(color.trim());
  if (!m) throw new Error('color must be #RRGGBB or #RRGGBBAA.');
  const hex = m[1];
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : 255;
  return [r, g, b, a];
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

type McpArgs = Record<string, unknown>;
type Region = { x: number; y: number; width: number; height: number };
function numeric(value: unknown, min: number, max: number, integer = false, key?: string) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new Error(`${key ? key + ': ' : ''}Expected ${integer ? 'integer' : 'number'} in [${min}, ${max}].`);
  }
  return value;
}

function optionalInteger(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER) {
  return value === undefined ? undefined : numeric(value, min, max, true);
}

function enumArg<T extends string>(value: unknown, key: string, values: readonly T[], fallback: T): T {
  if (value === undefined) return fallback;
  const match = values.find(option => option === value);
  if (match === undefined) throw new Error(`${key} must be one of: ${values.join(', ')}.`);
  return match;
}

function booleanArg(args: McpArgs, key: string, fallback: boolean): boolean {
  const value = args[key];
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw new Error(`${key} must be a boolean.`);
  return value;
}

function optionalString(args: McpArgs, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new Error(`${key} must be a string.`);
  return value;
}

function nonEmptyId(value: unknown, key: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${key} must be a non-empty string.`);
  return value.trim();
}

function optionalId(args: McpArgs, key: string): string | undefined {
  return args[key] === undefined ? undefined : nonEmptyId(args[key], key);
}

function idList(value: unknown, key: string): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${key} must be a non-empty array of IDs.`);
  return value.map(id => nonEmptyId(id, key));
}

function parseCelNumbering(args: McpArgs) {
  return {
    prefix: optionalString(args, 'prefix'),
    suffix: optionalString(args, 'suffix'),
    start: optionalInteger(args.start, 0),
    step: optionalInteger(args.step, 1, 100),
    padDigits: optionalInteger(args.padDigits, 0, 4),
  };
}

function parseSketchCleanupParams(args: McpArgs): SketchCleanupParams {
  const defaults = defaultCleanupParams;
  const amount = (key: keyof SketchCleanupParams, max: number, min = 0) =>
    numeric(args[key] === undefined ? defaults[key] : args[key], min, max, false, key);
  const mode = enumArg(args.mode, 'mode', ['retrace', 'preserve'], defaults.mode);
  const outputFormat = enumArg(args.outputFormat, 'outputFormat', ['vector', 'raster'], defaults.outputFormat);
  const customColor = optionalString(args, 'customColor') ?? defaults.customColor;
  if (!/^#[\da-f]{6}$/i.test(customColor)) throw new Error('customColor must be #RRGGBB.');
  return {
    ...defaults,
    mode,
    outputFormat: mode === 'preserve' ? 'raster' : outputFormat,
    scope: enumArg(args.scope, 'scope', ['layer', 'selection'], defaults.scope),
    lineWidth: amount('lineWidth', 12, 0.5),
    followOriginalWidth: booleanArg(args, 'followOriginalWidth', defaults.followOriginalWidth),
    widthDelta: amount('widthDelta', 6, -6),
    edgeMode: enumArg(args.edgeMode, 'edgeMode', ['smooth', 'crisp', 'hard'], defaults.edgeMode),
    smoothStrength: amount('smoothStrength', 100),
    cornerSensitivity: amount('cornerSensitivity', 100),
    denoiseLevel: amount('denoiseLevel', 100),
    gapCloseRadius: amount('gapCloseRadius', 16),
    colorMode: enumArg(args.colorMode, 'colorMode', ['black', 'foreground', 'custom', 'preserve'], defaults.colorMode),
    customColor,
    removeWhiteBg: booleanArg(args, 'removeWhiteBg', defaults.removeWhiteBg),
    faintLineBoost: amount('faintLineBoost', 100),
    threshold: amount('threshold', 255, 1),
    auxColorMode: enumArg(args.auxColorMode, 'auxColorMode', ['keep', 'remove', 'separate'], defaults.auxColorMode),
    multiStrokeCleanup: enumArg(args.multiStrokeCleanup, 'multiStrokeCleanup', ['off', 'conservative', 'smart'], defaults.multiStrokeCleanup),
    mergeRadius: amount('mergeRadius', 16),
  };
}

function* blocks(rect: Region) {
  const size = PLUGIN_LIMITS.maxTileRegionDim;
  for (let y = 0; y < rect.height; y += size) {
    for (let x = 0; x < rect.width; x += size) {
      yield { x: rect.x + x, y: rect.y + y, width: Math.min(size, rect.width - x), height: Math.min(size, rect.height - y) };
    }
  }
}

function pixelIO(rpc: PluginRpcHandler, args: McpArgs) {
  async function read(rect: Region, layerId: unknown = args.layerId, composite = false) {
    const out = new Uint8Array(rect.width * rect.height * 4);
    for (const part of blocks(rect)) {
      const { buffer } = await rpc(composite ? 'pixels.readComposite' : 'pixels.read', { layerId, rect: part });
      if (!buffer || buffer.byteLength !== part.width * part.height * 4) throw new Error('Invalid pixel response.');
      const data = new Uint8Array(buffer);
      for (let row = 0; row < part.height; row++) {
        const start = row * part.width * 4;
        out.set(data.subarray(start, start + part.width * 4), ((part.y - rect.y + row) * rect.width + part.x - rect.x) * 4);
      }
    }
    return out;
  }
  async function write(rect: Region, pixels: Uint8Array, layerId: unknown = args.layerId, respectSelection = args.respectSelection !== false) {
    for (const part of blocks(rect)) {
      const data = new Uint8Array(part.width * part.height * 4);
      for (let row = 0; row < part.height; row++) {
        const start = ((part.y - rect.y + row) * rect.width + part.x - rect.x) * 4;
        data.set(pixels.subarray(start, start + part.width * 4), row * part.width * 4);
      }
      await rpc('pixels.write', { layerId, patch: { ...part, respectSelection } }, data.buffer);
    }
    return { result: rect, mutated: true };
  }
  return { read, write };
}

function surface(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D unavailable.');
  return ctx;
}
function rgbaSurface(rect: Region, bytes: Uint8Array) {
  const ctx = surface(rect.width, rect.height);
  ctx.putImageData(new ImageData(new Uint8ClampedArray(bytes), rect.width, rect.height), 0, 0);
  return ctx;
}
function png(ctx: CanvasRenderingContext2D) {
  const url = ctx.canvas.toDataURL('image/png');
  if (!url.startsWith('data:image/png;base64,')) throw new Error('Cannot encode PNG.');
  return url.split(',')[1];
}
async function decodePixels(args: McpArgs, { width, height }: Region) {
  const isPng = typeof args.pngBase64 === 'string';
  if (isPng === (typeof args.rgbaBase64 === 'string')) throw new Error('Provide either rgbaBase64 or pngBase64.');
  const binary = atob(String(isPng ? args.pngBase64 : args.rgbaBase64));
  const data = new Uint8Array(binary.length);
  for (let i = 0; i < data.length; i++) data[i] = binary.charCodeAt(i);
  if (!isPng) {
    if (data.length !== width * height * 4) throw new Error('RGBA length mismatch.');
    return data;
  }
  const view = new DataView(data.buffer);
  if (data.length < 33 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
      view.getUint32(12) !== 0x49484452 || view.getUint32(16) !== width || view.getUint32(20) !== height) {
    throw new Error('Invalid PNG signature or dimensions.');
  }
  const image = await createImageBitmap(new Blob([data], { type: 'image/png' }));
  try {
    if (image.width !== width || image.height !== height) throw new Error('PNG size mismatch.');
    const ctx = surface(width, height);
    ctx.drawImage(image, 0, 0);
    return new Uint8Array(ctx.getImageData(0, 0, width, height).data);
  } finally { image.close(); }
}

// Mix in premultiplied space; the RPC boundary uses straight RGBA.
function compositePixels(dst: Uint8Array, src: Uint8Array, opacity: number, mode: 'replace' | 'source-over' | 'erase') {
  for (let i = 0; i < src.length; i += 4) {
    const alpha = src[i + 3] / 255 * opacity;
    const keep = dst[i + 3] / 255 * (1 - (mode === 'replace' ? opacity : alpha));
    const paint = mode === 'erase' ? 0 : alpha;
    const sum = paint + keep;
    for (let c = i; c < i + 3; c++) dst[c] = sum ? Math.round((src[c] * paint + dst[c] * keep) / sum) : 0;
    dst[i + 3] = Math.round(sum * 255);
  }
  return dst;
}

function filterPixels(args: McpArgs, pixels: Uint8Array, rect: Region) {
  const percent = (key: string) => numeric(args[key] ?? 0, -100, 100) / 100;
  const hue = numeric(args.hue ?? 0, -360, 360);
  const saturation = percent('saturation'), lightness = percent('lightness');
  const contrast = percent('contrast'), brightness = percent('brightness');
  const gain = (1 + contrast) / Math.max(0.001, 1 - contrast);
  if (args.kind === 'gaussian_blur') {
    for (let i = 0; i < pixels.length; i += 4) {
      for (let c = i; c < i + 3; c++) pixels[c] = Math.round(pixels[c] * pixels[i + 3] / 255);
    }
    const result = applyGaussianBlur({ pixels, ...rect }, numeric(args.radius ?? 4, 1, 32));
    for (let i = 0; i < result.length; i += 4) {
      const a = result[i + 3];
      for (let c = i; c < i + 3; c++) result[c] = a ? Math.min(255, Math.round(result[c] * 255 / a)) : 0;
    }
    return result;
  }
  const out = new Uint8ClampedArray(pixels.buffer, pixels.byteOffset, pixels.length);
  for (let i = 0; i < pixels.length; i += 4) {
    if (!pixels[i + 3]) continue;
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
    switch (args.kind) {
      case 'invert': out[i] = 255 - r; out[i + 1] = 255 - g; out[i + 2] = 255 - b; break;
      case 'grayscale': out[i] = out[i + 1] = out[i + 2] = 0.2126 * r + 0.7152 * g + 0.0722 * b; break;
      case 'brightness_contrast':
        for (let c = i; c < i + 3; c++) out[c] = (pixels[c] - 127.5) * gain + 127.5 + brightness * 255;
        break;
      case 'hsl': {
        const hsl = rgbToHsl(r, g, b);
        const rgb = hslToRgb(hsl.h + hue, hsl.s + saturation, hsl.l + lightness);
        out[i] = rgb.r; out[i + 1] = rgb.g; out[i + 2] = rgb.b;
        break;
      }
      default: throw new Error('Unknown filter.');
    }
  }
  return pixels;
}

function drawPixels(args: McpArgs, stroke: boolean, canvas: Region) {
  const shape = stroke ? 'stroke' : args.shape;
  const size = numeric(stroke ? args.size ?? 4 : args.strokeWidth ?? 1, 0.01, 2048);
  const hardness = stroke ? numeric(args.hardness ?? 1, 0, 1) : 1;
  const blur = (1 - hardness) * size * 0.22;
  const pad = Math.ceil(size / 2 + 3 * blur + 1);
  const coord = (value: unknown) => numeric(value, -100000, 100000);
  const box = shape === 'ellipse' || shape === 'rect';
  if (!box && !['stroke', 'line', 'polygon'].includes(String(shape))) throw new Error('Invalid shape.');
  const x = box ? coord(args.x) : 0, y = box ? coord(args.y) : 0;
  const w = box ? numeric(args.width, 0.01, 100000) : 0, h = box ? numeric(args.height, 0.01, 100000) : 0;
  const raw = box ? [{ x, y }, { x: x + w, y: y + h }] : args.points;
  if (!Array.isArray(raw) || raw.length > 16384 || raw.length < (stroke ? 1 : shape === 'polygon' ? 3 : 2)) throw new Error('Invalid points.');
  const pts = raw.map(p => ({ x: coord(p.x), y: coord(p.y), pressure: numeric(p.pressure ?? 1, 0, 1) }));
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const left = Math.max(0, Math.floor(Math.min(...xs)) - pad), top = Math.max(0, Math.floor(Math.min(...ys)) - pad);
  const width = Math.min(canvas.width, Math.ceil(Math.max(...xs)) + pad) - left;
  const height = Math.min(canvas.height, Math.ceil(Math.max(...ys)) + pad) - top;
  if (width <= 0 || height <= 0) throw new Error('Drawing outside canvas.');
  const rect = { x: left, y: top, width, height };
  let ctx = surface(width, height);
  ctx.translate(-left, -top);
  ctx.lineJoin = ctx.lineCap = 'round';
  ctx.lineWidth = size;
  const checked = (v: unknown) => { parseHexRgba(String(v)); return String(v).trim(); };
  if (stroke) {
    const ink = parseHexRgba(String(args.color ?? '#000000'));
    ctx.fillStyle = ctx.strokeStyle = `rgb(${ink[0]},${ink[1]},${ink[2]})`;
    let prev = pts[0];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[i + 1] ?? p;
      const end = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, pressure: (p.pressure + q.pressure) / 2 };
      if (p.pressure > 0) {
        ctx.beginPath();
        if (pts.length === 1) {
          ctx.arc(p.x, p.y, size * p.pressure / 2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.lineWidth = size * p.pressure;
          ctx.moveTo(prev.x, prev.y);
          ctx.quadraticCurveTo(p.x, p.y, end.x, end.y);
          ctx.stroke();
        }
      }
      prev = end;
    }
    if (blur || ink[3] !== 255) {
      const dest = surface(width, height);
      dest.globalAlpha = ink[3] / 255;
      if (blur) dest.filter = `blur(${blur}px)`;
      dest.drawImage(ctx.canvas, 0, 0);
      ctx = dest;
    }
  } else {
    ctx.beginPath();
    if (shape === 'ellipse') ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    else if (shape === 'rect') ctx.rect(x, y, w, h);
    else {
      ctx.moveTo(pts[0].x, pts[0].y);
      for (const pt of pts.slice(1)) ctx.lineTo(pt.x, pt.y);
      if (shape === 'polygon') ctx.closePath();
    }
    if (args.fillColor && shape !== 'line') { ctx.fillStyle = checked(args.fillColor); ctx.fill(); }
    if (args.strokeColor || !args.fillColor || shape === 'line') {
      ctx.strokeStyle = checked(args.strokeColor ?? args.fillColor ?? '#000000');
      ctx.stroke();
    }
  }
  return { rect, pixels: new Uint8Array(ctx.getImageData(0, 0, width, height).data) };
}

export interface McpCanvasHostExtras {
  createAnimationFolder?: (input: { name?: string; celCount?: number }) => Promise<{ folderId: string; celIds: string[] }>;
  addAnimationCel?: (input: { folderId: string; name?: string; frame?: number; hold?: number }) => Promise<{ layerId: string; folderId: string; frame: number }>;
  getCameraState?: () => unknown;
  setCameraState?: (input: Record<string, unknown>) => Promise<unknown>;
  setLayerEffects?: (layerId: string, effects: LayerEffectsMeta | null) => Promise<{ layerId: string; effects: LayerEffectsMeta | null }>;
  getVectorStrokes?: (layerId: string) => readonly VectorStroke[] | undefined;
  getForegroundColor?: () => string;
  createCleanedLayer?: (input: {
    sourceLayerId: string; name: string; outputFormat: 'vector' | 'raster';
    rgba: Uint8Array; strokes: CleanStroke[]; selectionMask?: Uint8Array | null; auxiliaryRgba?: Uint8Array;
  }) => Promise<{ layerId: string; name: string; layerType: 'vector' | 'raster'; auxiliaryLayerId?: string }>;
  createVectorLayer?: (input: {
    name: string; strokes: NewStroke[]; rgba: Uint8Array; aboveLayerId?: string; parentId?: string | null;
  }) => Promise<{ layerId: string; name: string }>;
  sketchCleanupFolder?: (input: {
    folderId: string; params: SketchCleanupParams; startFrame?: number; endFrame?: number; celIds?: string[]; suffix?: string;
  }) => Promise<{
    folderId: string; name: string; computedDrawings: number; referencedCels: number; totalSlots: number;
    outputFormat: 'vector' | 'raster'; celIds: string[];
  }>;
  convertLayersToFolder?: (input: {
    layerIds: string[]; order: 'bottomToTop' | 'topToBottom' | 'nameAsc' | 'nameDesc'; hold: number;
    renameMode: 'keep' | 'sequential'; prefix?: string; suffix?: string; start?: number; step?: number; padDigits?: number;
    copyInsteadOfMove: boolean; folderName?: string; destinationFolderId?: string; startFrame: number;
  }) => Promise<{ folderId: string; celIds: string[]; count: number }>;
  assignCel?: (input: {
    folderId: string; action: 'assign' | 'duplicate' | 'unassign'; celId: string; frame?: number; hold?: number;
  }) => Promise<{
    folderId: string; action: 'assign' | 'duplicate' | 'unassign'; celId: string;
    createdLayerId?: string; frame?: number; unassigned?: boolean;
  }>;
  batchRenameCels?: (input: {
    folderId?: string; celIds?: string[]; orderBasis: 'keep' | 'timeline' | 'bottomToTop' | 'topToBottom' | 'nameAsc' | 'nameDesc' | 'reverse';
    applyOrderToStack: boolean; renameMode: 'keep' | 'sequential' | 'findReplace';
    prefix?: string; suffix?: string; start?: number; step?: number; padDigits?: number; find?: string; replace?: string;
  }) => Promise<{ orderedIds: string[]; renames: Array<{ id: string; oldName: string; newName: string }>; skippedOthers: number; reordered: boolean }>;
  convertCelType?: (input: { layerId: string; targetType?: 'group' | 'single' }) => Promise<{
    previousLayerId: string; layerId: string; layerType: 'group' | 'raster' | 'vector'; remappedRefCount: number; converted: boolean;
  }>;
}

function sampleRegionColors(
  labels: Uint16Array,
  regions: readonly { id: number; edge: boolean; exterior?: boolean }[],
  colorPixels: Uint8Array,
): (string | null)[] {
  const sums = regions.map(() => [0, 0, 0, 0, 0]);
  for (let i = 0; i < labels.length; i++) {
    const id = labels[i];
    if (id <= 0 || id > regions.length) continue;
    const o = i * 4;
    const a = colorPixels[o + 3];
    if (a < 32) continue;
    const acc = sums[id - 1];
    acc[0] += colorPixels[o] * a;
    acc[1] += colorPixels[o + 1] * a;
    acc[2] += colorPixels[o + 2] * a;
    acc[3] += a;
    acc[4] += 1;
  }
  return regions.map((region, idx) => {
    if (region.exterior || region.edge) return null;
    const [r, g, b, a, count] = sums[idx];
    if (count < 4 || a <= 0) return null;
    const hex = (v: number) => Math.max(0, Math.min(255, Math.round(v / a))).toString(16).padStart(2, '0');
    return `#${hex(r)}${hex(g)}${hex(b)}`;
  });
}

function parseHexColor(hex: string): [number, number, number, number] {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  const a = clean.length >= 8 ? (parseInt(clean.slice(6, 8), 16) || 255) : 255;
  return [r, g, b, a];
}

/**
 * Executes an incoming Local MCP Server canvas tool request through the exact same
 * PluginCanvasTransaction, ACL, and ScopedUndoManager pipeline used by v2/v2.5 plugins.
 */
export async function executeMcpCanvasTool(options: {
  tx: PluginCanvasTransaction;
  onUndo?: () => void | Promise<void>;
  onRedo?: () => void | Promise<void>;
  hostExtras?: McpCanvasHostExtras;
  canvasInfo: { width: number; height: number; dpi: number; tileSize: number; createdAt?: number | null; updatedAt?: number | null };
  toolName: string;
  args: Record<string, unknown>;
  allowWrite: boolean;
  isCollaborativeRoom: boolean;
}): Promise<{ result: unknown; mutated: boolean }> {
  const { tx, canvasInfo, toolName, args, allowWrite, isCollaborativeRoom, hostExtras } = options;

  const policy = checkV3RuntimePolicy(isCollaborativeRoom, true);
  if (!policy.allowed) {
    throw new Error(policy.message || 'MCP canvas access is blocked in this mode.');
  }
  assertMcpToolAllowed(toolName, allowWrite);
  assertNoStabilizerMutation(args);

  const rpc = tx.createRpcHandler();

  const { read, write } = pixelIO(rpc, args);
  const { width, height } = canvasInfo;
  const canvas = { x: 0, y: 0, width, height };
  const layerId = args.layerId;
  const point = () => ({ x: numeric(args.x, 0, width - 1, true), y: numeric(args.y, 0, height - 1, true) });
  const region = (limit: number) => {
    const { x, y } = point();
    return { x, y, width: numeric(args.width, 1, Math.min(limit, width - x), true),
      height: numeric(args.height, 1, Math.min(limit, height - y), true) };
  };
  const composite = args.source === 'composite' || (args.source === undefined && !layerId);
  const call = async (method: Parameters<PluginRpcHandler>[0], mutated: boolean, params: unknown = args) =>
    ({ result: (await rpc(method, params)).result, mutated });

  switch (toolName) {
    case 'canvas.get_info': {
      const active = (await rpc('layers.getActive', {})).result as { id: string } | null;
      const layers = (await rpc('layers.list', {})).result as unknown[];
      const selection = (await rpc('selection.getInfo', {})).result as { hasSelection: boolean };
      return { result: {
        ...canvasInfo, createdAt: canvasInfo.createdAt ?? null, updatedAt: canvasInfo.updatedAt ?? null,
        activeLayerId: active?.id ?? null, layerCount: layers.length, hasSelection: selection.hasSelection,
      }, mutated: false };
    }
    case 'canvas.capture_preview': {
      const scale = Math.min(1, Math.min(1024, numeric(args.maxSide ?? 512, 1, Number.MAX_SAFE_INTEGER, true)) / Math.max(width, height));
      const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
      const ctx = surface(w, h);
      ctx.imageSmoothingQuality = 'high';
      for (const part of blocks(canvas)) {
        const tile = rgbaSurface(part, await read(part, layerId, !layerId));
        ctx.drawImage(tile.canvas, part.x * w / width, part.y * h / height, part.width * w / width, part.height * h / height);
      }
      return { result: { width: w, height: h, pngBase64: png(ctx) }, mutated: false };
    }
    case 'pixels.sample_color': {
      const bytes = await read({ ...point(), width: 1, height: 1 }, layerId, composite);
      const [r, g, b, a] = bytes;
      const hex = '#' + Array.from(bytes, c => c.toString(16).padStart(2, '0')).join('').toUpperCase();
      return { result: { r, g, b, a, hex }, mutated: false };
    }
    case 'pixels.read_region': {
      const rect = region(1024);
      const data = await read(rect, layerId, composite);
      const payload = args.format === 'png' ? { pngBase64: png(rgbaSurface(rect, data)) } : { rgbaBase64: bytesToBase64(data) };
      return { result: { ...rect, ...payload }, mutated: false };
    }
    case 'pixels.get_bounds': return call('pixels.getNonEmptyBounds', false);
    case 'pixels.fill_rect': {
      const rect = region(2048);
      const color = parseHexRgba(String(args.color));
      const data = new Uint8Array(rect.width * rect.height * 4);
      for (let i = 0; i < data.length; i += 4) data.set(color, i);
      return write(rect, data);
    }
    case 'pixels.write_region': {
      const rect = region(2048);
      const opacity = numeric(args.opacity ?? 1, 0, 1);
      const mode = args.blendMode ?? 'replace';
      if (mode !== 'replace' && mode !== 'source-over') throw new Error('Invalid pixel blend mode.');
      const data = await decodePixels(args, rect);
      return write(rect, mode === 'replace' && opacity === 1 ? data : compositePixels(await read(rect), data, opacity, mode));
    }
    case 'pixels.draw_stroke':
    case 'pixels.draw_shape': {
      const stroke = toolName === 'pixels.draw_stroke';
      const { rect, pixels } = drawPixels(args, stroke, canvas);
      const mode = stroke && args.eraser === true ? 'erase' : 'source-over';
      return write(rect, compositePixels(await read(rect), pixels, numeric(args.opacity ?? 1, 0, 1), mode));
    }
    case 'pixels.flood_fill': {
      const seed = point();
      const color = parseHexRgba(String(args.color));
      const tolerance = numeric(args.tolerance ?? 24, 0, 255, true);
      const gap = numeric(args.gapClosing ?? 0, 0, 12, true);
      const expand = numeric(args.expandPx ?? 0, -4, 8, true);
      const ref = args.referenceLayerId ?? (args.sampleAllLayers === false ? layerId : null);
      // Match the workspace bucket's tiled path on large canvases. Avoid full RGBA and
      // distance/queue arrays when a fill only touches a small part of the image.
      let tiled: Awaited<ReturnType<typeof tiledBucketFill>> = null;
      let mask: Uint8Array | null = null;
      if (width * height >= 16_000_000 && args.contiguous !== false && expand >= 0) {
        const readRef = (r: { x: number; y: number; w: number; h: number }) =>
          read({ x: r.x, y: r.y, width: r.w, height: r.h }, ref, ref == null);
        const current = () => true;
        if (gap) tiled = await tiledGapClosedFill(width, height, [seed], tolerance, gap, expand, readRef, current);
        tiled ??= await tiledBucketFill(width, height, [seed], tolerance, expand, false, readRef, current);
        if (!tiled) return { result: { filled: 0 }, mutated: false };
      } else {
        const pixels = await read(canvas, ref, ref == null);
        if (args.contiguous === false) {
          mask = floodFillMagicWand(pixels, width, height, seed.x, seed.y, tolerance, false).data;
          if (expand > 0) mask = expandSelectionMask(mask, width, height, expand);
        } else {
          const fill = bucketMask(pixels, width, height, [seed], tolerance, Math.max(0, expand), false, gap);
          if (!fill) return { result: { filled: 0 }, mutated: false };
          mask = fill.data;
        }
        if (mask && expand < 0) mask = contractSelectionMask(mask, width, height, -expand);
      }
      let filled = 0;
      for (const part of blocks(canvas)) {
        const tileRect = { x: part.x, y: part.y, w: part.width, h: part.height };
        if (tiled?.isRectEmpty(tileRect)) continue;
        const local = tiled?.maskFor(tileRect);
        let data: Uint8Array | undefined;
        for (let y = 0; y < part.height; y++) {
          for (let x = 0; x < part.width; x++) {
            if (local && !local[y * part.width + x]) continue;
            if (mask && !mask[(part.y + y) * width + part.x + x]) continue;
            data ??= await read(part);
            data.set(color, (y * part.width + x) * 4);
            filled++;
          }
        }
        if (data) await write(part, data);
      }
      return { result: { filled }, mutated: filled > 0 };
    }
    case 'filters.apply':
    case 'layers.clear': {
      const rect = (await rpc('pixels.getNonEmptyBounds', { layerId })).result as Region | null;
      if (!rect) return { result: { empty: true }, mutated: false };
      if (toolName === 'layers.clear') {
        const layer = (await rpc('layers.get', { layerId })).result as { alphaLocked?: boolean } | null;
        if (layer?.alphaLocked) throw new Error('Unlock layer alpha before clearing.');
        for (const part of blocks(rect)) await write(part, new Uint8Array(part.width * part.height * 4));
        return { result: rect, mutated: true };
      }
      const pad = args.kind === 'gaussian_blur' ? Math.ceil(numeric(args.radius ?? 4, 1, 32)) : 0;
      const x = Math.max(0, rect.x - pad), y = Math.max(0, rect.y - pad);
      const area = { x, y, width: Math.min(width, rect.x + rect.width + pad) - x, height: Math.min(height, rect.y + rect.height + pad) - y };
      return write(area, filterPixels(args, await read(area), area));
    }
    case 'layers.list': return call('layers.list', false);
    case 'layers.get': return call('layers.get', false);
    case 'layers.get_active': return call('layers.getActive', false);
    case 'layers.reorder': return call('layers.reorder', true);
    case 'layers.delete': return call('layers.delete', true);
    case 'layers.set_active': return call('layers.setActive', true);
    case 'layers.create':
    case 'layers.duplicate': {
      const duplicate = toolName === 'layers.duplicate';
      const source = duplicate ? (await rpc('layers.get', { layerId })).result as McpArgs : args;
      if (!source || (duplicate && source.layerType !== 'raster')) throw new Error('Expected raster layer.');
      const name = String(args.name ?? (duplicate ? source.name : 'MCP Layer')).trim().slice(0, 80) || 'MCP Layer';
      const created = (await rpc('layers.create', {
        name, blendMode: source.blendMode, opacity: source.opacity, parentId: source.parentId,
        aboveLayerId: duplicate ? layerId : args.aboveLayerId, select: args.select === true,
      })).result as { id: string };
      if (duplicate) {
        for (const part of blocks(canvas)) await write(part, await read(part), created.id, false);
      }
      const patch = Object.fromEntries(['clipToBelow', 'alphaLocked', 'isVisible']
        .filter(k => source[k] !== undefined).map(k => [k, source[k]]));
      if (Object.keys(patch).length) await rpc('layers.update', { layerId: created.id, patch });
      return call('layers.get', true, { layerId: created.id });
    }
    case 'layers.update': {
      const { layerId, ...patch } = args;
      return call('layers.update', true, { layerId, patch });
    }
    case 'selection.get_state': return call('selection.getInfo', false);
    case 'selection.set_rect':
    case 'selection.set_ellipse':
      return call(toolName === 'selection.set_rect' ? 'selection.selectRect' : 'selection.selectEllipse', true,
        { rect: args.rect ?? args, mode: args.mode });
    case 'selection.set_polygon': return call('selection.selectPolygon', true);
    case 'selection.from_layer': {
      for (const part of blocks(canvas)) {
        const bytes = await read(part);
        const mask = new Uint8Array(part.width * part.height);
        for (let i = 0; i < mask.length; i++) mask[i] = bytes[4 * i + 3];
        await rpc('selection.writeMask', { patch: part, mode: 'replace' }, mask.buffer);
      }
      return call('selection.getInfo', true);
    }
    case 'selection.modify': {
      const action = args.action;
      if (action !== 'clear' && action !== 'invert' && action !== 'expand' && action !== 'contract' && action !== 'feather') throw new Error('Invalid selection action.');
      return call(`selection.${action}`, true, { radius: args.radius ?? 1 });
    }
    case 'brush.get_state': return call('brush.get', false);
    case 'brush.set_state': return call('brush.set', true);
    case 'timeline.get_state': return call('timeline.getState', false);
    case 'timeline.set_frame': return call('timeline.setFrame', true);
    case 'timeline.configure': {
      if (args.fps !== undefined) await rpc('timeline.setFps', args);
      if (args.length !== undefined) await rpc('timeline.setLength', args);
      if (args.loop !== undefined) await rpc('timeline.setLoop', args);
      if (args.rangeStart !== undefined || args.rangeEnd !== undefined) {
        const state = (await rpc('timeline.getState', {})).result as { length: number; range: { start: number; end: number } | null };
        await rpc('timeline.setRange', { range: {
          start: args.rangeStart ?? state.range?.start ?? 0, end: args.rangeEnd ?? state.range?.end ?? state.length - 1,
        } });
      }
      return call('timeline.getState', true);
    }
    case 'keyframes.list': return call('keyframes.list', false);
    case 'keyframes.set': {
      const { layerId, ...keyframe } = args;
      return call('keyframes.set', true, { layerId, keyframe });
    }
    case 'keyframes.remove': return call('keyframes.remove', true);
    case 'keyframes.clear': return call('keyframes.clear', true);
    case 'history.undo':
    case 'history.redo': {
      const handler = toolName === 'history.undo' ? options.onUndo : options.onRedo;
      if (!handler) throw new Error('History unavailable.');
      await handler();
      return { result: { requested: true }, mutated: true };
    }

    case 'scene3d.get_state': {
      const sc = scene3dStore.get();
      return {
        result: {
          selectedObjectId: scene3dStore.getSelectedObjectId(),
          objectCount: sc.objects.length,
          objects: sc.objects.map((o) => ({
            id: o.id,
            kind: o.kind,
            prop: o.prop,
            name: o.name,
            visible: o.visible,
            color: o.color,
            position: o.position,
            rotation: o.rotation,
            scale: o.scale,
          })),
          light: sc.light,
          overlay: sc.overlay,
          keyframeFrames: (sc.keyframes ?? []).map((k) => k.frame),
        },
        mutated: false,
      };
    }

    case 'scene3d.set_light': {
      scene3dStore.update((d) => {
        if (typeof args.azimuth === 'number' && Number.isFinite(args.azimuth)) d.light.azimuth = args.azimuth;
        if (typeof args.elevation === 'number' && Number.isFinite(args.elevation)) d.light.elevation = args.elevation;
        if (typeof args.intensity === 'number' && Number.isFinite(args.intensity)) d.light.intensity = args.intensity;
        if (typeof args.color === 'string' && /^#[0-9a-f]{6}$/i.test(args.color)) d.light.color = args.color.toLowerCase();
        if (typeof args.shadows === 'boolean') d.light.shadows = args.shadows;
        if (typeof args.receiveLight === 'boolean') d.light.receiveLight = args.receiveLight;
        if (args.shading === 'smooth' || args.shading === 'cel2' || args.shading === 'cel3') d.light.shading = args.shading as ShadingStyle;
        if (typeof args.sharpness === 'number' && Number.isFinite(args.sharpness)) d.light.sharpness = args.sharpness;
        if (typeof args.celThreshold === 'number' && Number.isFinite(args.celThreshold)) d.light.celThreshold = args.celThreshold;
        if (typeof args.shadowColor === 'string' && /^#[0-9a-f]{6}$/i.test(args.shadowColor)) d.light.shadowColor = args.shadowColor.toLowerCase();
        if (typeof args.outlineEnabled === 'boolean') d.light.outlineEnabled = args.outlineEnabled;
        if (typeof args.outlineWidth === 'number' && Number.isFinite(args.outlineWidth)) d.light.outlineWidth = args.outlineWidth;
        if (args.ambientMode === 'color' || args.ambientMode === 'preset' || args.ambientMode === 'image') d.light.ambient.mode = args.ambientMode;
        if (typeof args.ambientColor === 'string' && /^#[0-9a-f]{6}$/i.test(args.ambientColor)) d.light.ambient.color = args.ambientColor.toLowerCase();
        if (typeof args.ambientIntensity === 'number' && Number.isFinite(args.ambientIntensity)) d.light.ambient.intensity = args.ambientIntensity;
        if (args.ambientPreset === 'studio' || args.ambientPreset === 'warmSun' || args.ambientPreset === 'coolNight' || args.ambientPreset === 'metallicStudio') {
          d.light.ambient.preset = args.ambientPreset as AmbientPresetId;
        }
      });
      return { result: { light: scene3dStore.get().light }, mutated: false };
    }

    case 'scene3d.add_object': {
      let createdId = '';
      scene3dStore.update((d) => {
        const isMannequin = args.kind === 'mannequin';
        const propName = typeof args.prop === 'string' && (PROP_KINDS as readonly string[]).includes(args.prop)
          ? (args.prop as PropKind)
          : 'folded_card';
        const obj = isMannequin
          ? createMannequin([0, 0, -4], typeof args.name === 'string' ? args.name : 'Mannequin')
          : createProp(propName, [0, 0.45, -2.2], typeof args.name === 'string' ? args.name : propName);
        if (typeof args.color === 'string' && /^#[0-9a-f]{6}$/i.test(args.color)) obj.color = args.color.toLowerCase();
        d.objects.push(obj);
        d.overlay.visible = true;
        createdId = obj.id;
      });
      if (createdId) scene3dStore.setSelectedObjectId(createdId);
      return { result: { id: createdId, objectCount: scene3dStore.get().objects.length }, mutated: false };
    }

    case 'scene3d.set_keyframe': {
      const frame = Math.max(0, Math.round(Number(args.frame) || 0));
      const easing: Scene3DKeyframe['easing'] =
        args.easing === 'linear' || args.easing === 'easeIn' || args.easing === 'easeOut' || args.easing === 'easeInOut' || args.easing === 'hold'
          ? args.easing
          : 'easeInOut';
      scene3dStore.update((d) => {
        d.keyframes = upsertScene3DKeyframe(d.keyframes, captureScene3DKeyframe(d, frame, easing));
        d.overlay.visible = true;
      });
      return {
        result: { frame, keyframeFrames: (scene3dStore.get().keyframes ?? []).map((k) => k.frame) },
        mutated: false,
      };
    }

    case 'scene3d.snap_to_surface': {
      const sc = scene3dStore.get();
      const targetId = typeof args.objectId === 'string' && sc.objects.some((o) => o.id === args.objectId)
        ? args.objectId
        : (scene3dStore.getSelectedObjectId() ?? sc.objects[0]?.id ?? null);
      if (!targetId) throw new Error('No 3D object to snap.');
      const targetY = await snapSceneObjectToSurface(sc, targetId);
      if (targetY === null) throw new Error('Failed to compute surface snap height.');
      scene3dStore.update((d) => {
        const obj = d.objects.find((o) => o.id === targetId);
        if (obj) obj.position[1] = targetY;
      });
      return { result: { objectId: targetId, y: targetY }, mutated: false };
    }

    case 'materials.list': {
      const folders = materialLibraryStore.getFolders();
      const allItems = materialLibraryStore.getItems();
      const items = filterMaterialItems(allItems, folders, {
        folderId: typeof args.folderId === 'string' ? args.folderId : undefined,
        search: typeof args.search === 'string' ? args.search : undefined,
      });
      return {
        result: {
          folders: folders.map((f) => ({ id: f.id, name: f.name, parentId: f.parentId })),
          tags: materialLibraryStore.getAllTags(),
          items: items.map((i) => ({ id: i.id, name: i.name, category: i.category, folderId: i.folderId, tags: i.tags })),
        },
        mutated: false,
      };
    }

    case 'material_brush.get_state': {
      return {
        result: {
          config: materialBrushStore.get(),
          presets: MATERIAL_BRUSH_PRESETS.map((p) => ({
            id: p.id,
            metallic: p.metallic,
            smoothness: p.smoothness,
            bump: p.bump,
            foilGrain: p.foilGrain,
          })),
        },
        mutated: false,
      };
    }

    case 'material_brush.set_preset': {
      const patch: Record<string, unknown> = {};
      if (typeof args.presetId === 'string' && MATERIAL_BRUSH_PRESETS.some((p) => p.id === args.presetId)) {
        materialBrushStore.applyPreset(args.presetId as Exclude<MaterialBrushPresetId, 'custom'>, args.enabled !== false);
      }
      if (typeof args.enabled === 'boolean') patch.enabled = args.enabled;
      if (typeof args.metallic === 'number' && Number.isFinite(args.metallic)) patch.metallic = Math.max(0, Math.min(1, args.metallic));
      if (typeof args.smoothness === 'number' && Number.isFinite(args.smoothness)) patch.smoothness = Math.max(0, Math.min(1, args.smoothness));
      if (typeof args.bump === 'number' && Number.isFinite(args.bump)) patch.bump = Math.max(0, Math.min(1, args.bump));
      if (typeof args.foilGrain === 'number' && Number.isFinite(args.foilGrain)) patch.foilGrain = Math.max(0, Math.min(1, args.foilGrain));
      if (Object.keys(patch).length > 0) materialBrushStore.update(patch);
      return { result: materialBrushStore.get(), mutated: false };
    }

    case 'layers.sketch_cleanup': {
      const params = parseSketchCleanupParams(args);
      const targetId = optionalId(args, 'layerId') ??
        ((await rpc('layers.getActive', {})).result as { id: string } | null)?.id;
      if (!targetId) throw new Error('Sketch cleanup requires a source layer.');
      const name = optionalString(args, 'name')?.trim() || 'Cleaned Line Art';
      let selectionMask: Uint8Array | null = null;
      if (params.scope === 'selection') {
        const info = (await rpc('selection.getInfo', {})).result as { hasSelection: boolean };
        if (!info.hasSelection) throw new Error('Selection scope requires an active selection.');
        selectionMask = new Uint8Array(width * height);
        for (const rect of blocks(canvas)) {
          const { buffer } = await rpc('selection.readMask', { rect });
          if (buffer?.byteLength !== rect.width * rect.height) throw new Error('Invalid selection mask response.');
          const bytes = new Uint8Array(buffer);
          for (let row = 0; row < rect.height; row++) {
            selectionMask.set(bytes.subarray(row * rect.width, (row + 1) * rect.width),
              (rect.y + row) * width + rect.x);
          }
        }
      }
      const strokes = params.mode === 'retrace' ? hostExtras?.getVectorStrokes?.(targetId) : undefined;
      const source = strokes?.length
        ? { strokes }
        : { rgba: straightToPremultiplied(await read(canvas, targetId, false)) };
      const result = new SketchCleanupPipeline().run(
        { ...source, width, height, sourceFingerprint: targetId, mask: selectionMask },
        params, hostExtras?.getForegroundColor?.(),
      );
      let cleaned: { layerId: string; name: string; auxiliaryLayerId?: string };
      if (hostExtras?.createCleanedLayer) {
        cleaned = await hostExtras.createCleanedLayer({
          sourceLayerId: targetId, name, outputFormat: result.outputFormat, rgba: result.rgba,
          strokes: result.strokes, selectionMask, auxiliaryRgba: result.auxiliary,
        });
      } else {
        const created = (await rpc('layers.create', { name })).result as { id: string; name?: string };
        await write(canvas, premultipliedToStraight(result.rgba), created.id, false);
        cleaned = { layerId: created.id, name: created.name ?? name };
      }
      const round = (value: number) => Math.round(value * 100) / 100;
      return {
        result: {
          layerId: cleaned.layerId,
          name: cleaned.name,
          layerType: result.outputFormat,
          strokeCount: result.strokes.length,
          openGapCount: result.markers.length,
          gapMarkers: result.markers.map(({ x, y, candidate }) => ({
            x: round(x), y: round(y),
            ...(candidate ? { candidate: { x: round(candidate.x), y: round(candidate.y) } } : {}),
          })),
          ...(cleaned.auxiliaryLayerId ? { auxiliaryLayerId: cleaned.auxiliaryLayerId } : {}),
        },
        mutated: true,
      };
    }

    case 'animation.inbetween': {
      const fromLayerId = typeof args.fromLayerId === 'string' && args.fromLayerId.trim() ? args.fromLayerId.trim() : '';
      const toLayerId = typeof args.toLayerId === 'string' && args.toLayerId.trim() ? args.toLayerId.trim() : '';
      if (!fromLayerId || !toLayerId) throw new Error('fromLayerId and toLayerId are required.');
      const outputFormat = enumArg(args.outputFormat, 'outputFormat', ['raster', 'vector'], 'raster');
      const gap = numeric(args.gapClosing ?? 2, 0, 16);
      const fromPx = await read(canvas, fromLayerId, false);
      const toPx = await read(canvas, toLayerId, false);
      const fromStrokes = hostExtras?.getVectorStrokes?.(fromLayerId);
      const toStrokes = hostExtras?.getVectorStrokes?.(toLayerId);
      const session = new TweenSession(width, height);
      const loaded = session.load(
        { pixels: straightToPremultiplied(fromPx), strokes: fromStrokes ? [...fromStrokes] : undefined },
        { pixels: straightToPremultiplied(toPx), strokes: toStrokes ? [...toStrokes] : undefined },
        gap,
      );
      if (loaded.problem) {
        throw new Error(`In-between source issue on ${loaded.problem.side}: ${loaded.problem.why}`);
      }
      const matched = session.find([]);
      const stepCount = args.steps !== undefined ? numeric(args.steps, 1, 16, true) : 1;
      const fractions = args.steps !== undefined
        ? Array.from({ length: stepCount }, (_, i) => (i + 1) / (stepCount + 1))
        : [numeric(args.t ?? 0.5, 0.01, 0.99)];
      const prefix = typeof args.namePrefix === 'string' && args.namePrefix.trim() ? args.namePrefix.trim().slice(0, 48) : 'Inbetween';
      const requestedTarget = typeof args.targetLayerId === 'string' ? args.targetLayerId.trim() : '';
      const createdLayerIds: string[] = [];
      const targetLayerIds: string[] = [];
      const strokeCounts: number[] = [];
      for (let i = 0; i < fractions.length; i++) {
        const fraction = fractions[i];
        const name = fractions.length === 1 ? prefix : `${prefix} ${i + 1}/${fractions.length}`;
        let destId = fractions.length === 1 ? requestedTarget : '';
        let vectorPixels: Uint8Array | undefined;
        if (outputFormat === 'vector') {
          const strokes = session.strokes(fraction, [0, 0]);
          const rgba = rasterizeCleanStrokes(strokes, width, height, 'smooth');
          strokeCounts.push(strokes.length);
          if (!requestedTarget && hostExtras?.createVectorLayer) {
            const created = await hostExtras.createVectorLayer({ name, strokes, rgba });
            createdLayerIds.push(created.layerId);
            targetLayerIds.push(created.layerId);
            continue;
          }
          vectorPixels = premultipliedToStraight(rgba);
        }
        if (!destId) {
          const created = (await rpc('layers.create', { name })).result as { id: string };
          destId = created.id;
          createdLayerIds.push(destId);
        }
        const drawn = vectorPixels ?? session.draw(fraction, [0, 0]);
        await write(canvas, drawn, destId, false);
        targetLayerIds.push(destId);
      }
      return {
        result: {
          createdLayerIds,
          targetLayerIds,
          fractions,
          matchedRatio: matched.found,
          gapsCount: matched.gaps.length,
          ...(outputFormat === 'vector' ? { outputFormat, strokeCounts } : {}),
        },
        mutated: true,
      };
    }

    case 'animation.auto_color': {
      const refLineId = typeof args.referenceLineLayerId === 'string' ? args.referenceLineLayerId.trim() : '';
      const refColorId = typeof args.referenceColorLayerId === 'string' ? args.referenceColorLayerId.trim() : '';
      const targetLines = Array.isArray(args.targetLineLayerIds)
        ? args.targetLineLayerIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
        : [];
      if (!refLineId || !refColorId || !targetLines.length) {
        throw new Error('referenceLineLayerId, referenceColorLayerId and non-empty targetLineLayerIds are required.');
      }
      const targetColorsArg = Array.isArray(args.targetColorLayerIds) ? args.targetColorLayerIds : [];
      const gap = numeric(args.gapClosing ?? 2, 0, 16);
      const prefix = typeof args.namePrefix === 'string' && args.namePrefix.trim() ? args.namePrefix.trim().slice(0, 48) : 'AutoColor';
      const refLinePx = await read(canvas, refLineId, false);
      const refColorPx = await read(canvas, refColorId, false);
      const refSeg = segmentLines(refLinePx, width, height, { gap, threshold: 48 });
      const refColors = sampleRegionColors(refSeg.labels, refSeg.map.regions, refColorPx);
      const refs: ColoredFrame[] = [{ map: refSeg.map, colors: refColors }];
      const frames: Array<{ lineLayerId: string; colorLayerId: string; filledRegions: number; uncertainRegions: number; leakBlockedCount: number }> = [];
      for (let i = 0; i < targetLines.length; i++) {
        const lineId = targetLines[i];
        const linePx = await read(canvas, lineId, false);
        const targetSeg = segmentLines(linePx, width, height, { gap, threshold: 48 });
        const guesses = guessColors(refs, targetSeg.map);
        const paletteByRegion = new Map<number, [number, number, number, number]>();
        let filledRegions = 0;
        let uncertainRegions = 0;
        let leakBlockedCount = 0;
        for (let r = 0; r < targetSeg.map.regions.length; r++) {
          const region = targetSeg.map.regions[r];
          if (region.exterior || region.edge) continue;
          const g = guesses[r];
          if (!g) continue;
          if (g.braked) {
            leakBlockedCount++;
            continue;
          }
          if (typeof g.color !== 'string') continue;
          if (g.sure >= SURE_ENOUGH) {
            paletteByRegion.set(region.id, parseHexColor(g.color));
            filledRegions++;
          } else {
            uncertainRegions++;
          }
        }
        const out = new Uint8Array(width * height * 4);
        const sourceLabels = targetSeg.labels;
        for (let p = 0; p < sourceLabels.length; p++) {
          const rid = sourceLabels[p];
          if (rid <= 0) continue;
          const rgba = paletteByRegion.get(rid);
          if (!rgba) continue;
          const o = p * 4;
          out[o] = rgba[0];
          out[o + 1] = rgba[1];
          out[o + 2] = rgba[2];
          out[o + 3] = rgba[3];
        }
        let colorLayerId = typeof targetColorsArg[i] === 'string' && targetColorsArg[i].trim()
          ? (targetColorsArg[i] as string).trim()
          : '';
        if (!colorLayerId) {
          const created = (await rpc('layers.create', {
            name: targetLines.length === 1 ? prefix : `${prefix} ${i + 1}`,
          })).result as { id: string };
          colorLayerId = created.id;
        }
        await write(canvas, out, colorLayerId, false);
        frames.push({ lineLayerId: lineId, colorLayerId, filledRegions, uncertainRegions, leakBlockedCount });
      }
      return { result: { frames }, mutated: true };
    }

    case 'animation.create_folder': {
      if (!options.hostExtras?.createAnimationFolder) {
        throw new Error('Animation folder creation is unavailable in this environment.');
      }
      const celCount = args.celCount !== undefined ? numeric(args.celCount, 1, 24, true) : 1;
      const name = typeof args.name === 'string' && args.name.trim() ? args.name.trim().slice(0, 60) : undefined;
      return { result: await options.hostExtras.createAnimationFolder({ name, celCount }), mutated: true };
    }

    case 'animation.add_cel': {
      if (!options.hostExtras?.addAnimationCel) {
        throw new Error('Animation cel creation is unavailable in this environment.');
      }
      const folderId = typeof args.folderId === 'string' ? args.folderId.trim() : '';
      if (!folderId) throw new Error('folderId is required.');
      const name = typeof args.name === 'string' && args.name.trim() ? args.name.trim().slice(0, 60) : undefined;
      const frame = args.frame !== undefined ? numeric(args.frame, 0, 10000, true) : undefined;
      const hold = args.hold !== undefined ? numeric(args.hold, 1, 240, true) : undefined;
      return { result: await options.hostExtras.addAnimationCel({ folderId, name, frame, hold }), mutated: true };
    }

    case 'animation.sketch_cleanup_folder': {
      const folderId = nonEmptyId(args.folderId, 'folderId');
      const params = parseSketchCleanupParams({ ...args, scope: 'layer' });
      params.temporalStabilize = booleanArg(args, 'temporalStabilize', params.temporalStabilize);
      const startFrame = optionalInteger(args.startFrame, 0);
      const endFrame = optionalInteger(args.endFrame, 0);
      if (startFrame !== undefined && endFrame !== undefined && startFrame > endFrame) {
        throw new Error('endFrame must be greater than or equal to startFrame.');
      }
      const celIds = args.celIds === undefined ? undefined : idList(args.celIds, 'celIds');
      const suffix = optionalString(args, 'suffix');
      if (!hostExtras?.sketchCleanupFolder) throw new Error('Animation folder sketch cleanup is unavailable in this environment.');
      const result = await hostExtras.sketchCleanupFolder({ folderId, params, startFrame, endFrame, celIds, suffix });
      return { result, mutated: true };
    }

    case 'animation.convert_layers_to_folder': {
      const input = {
        layerIds: idList(args.layerIds, 'layerIds'),
        order: enumArg(args.order, 'order', ['bottomToTop', 'topToBottom', 'nameAsc', 'nameDesc'], 'bottomToTop'),
        hold: optionalInteger(args.hold, 1, 240) ?? 1,
        renameMode: enumArg(args.renameMode, 'renameMode', ['keep', 'sequential'], 'keep'),
        ...parseCelNumbering(args),
        copyInsteadOfMove: booleanArg(args, 'copyInsteadOfMove', false),
        folderName: optionalString(args, 'folderName'),
        destinationFolderId: optionalId(args, 'destinationFolderId'),
        startFrame: optionalInteger(args.startFrame, 0) ?? 0,
      };
      if (!hostExtras?.convertLayersToFolder) throw new Error('Converting layers to an animation folder is unavailable in this environment.');
      return { result: await hostExtras.convertLayersToFolder(input), mutated: true };
    }

    case 'animation.assign_cel': {
      const folderId = nonEmptyId(args.folderId, 'folderId');
      const action = enumArg(args.action, 'action', ['assign', 'duplicate', 'unassign'], 'assign');
      const celId = optionalId(args, 'celId');
      const entryId = optionalId(args, 'entryId');
      const targetId = action === 'unassign' ? entryId ?? celId : celId ?? entryId;
      if (!targetId) throw new Error('celId or entryId is required.');
      const frame = optionalInteger(args.frame, 0);
      if (action !== 'unassign' && frame === undefined) throw new Error('frame is required to assign or duplicate a cel.');
      const hold = optionalInteger(args.hold, 1, 240);
      if (!hostExtras?.assignCel) throw new Error('Animation cel assignment is unavailable in this environment.');
      return { result: await hostExtras.assignCel({ folderId, action, celId: targetId, frame, hold }), mutated: true };
    }

    case 'animation.batch_rename_cels': {
      const input = {
        folderId: optionalId(args, 'folderId'),
        celIds: args.celIds === undefined ? undefined : idList(args.celIds, 'celIds'),
        orderBasis: enumArg(args.orderBasis, 'orderBasis', ['keep', 'timeline', 'bottomToTop', 'topToBottom', 'nameAsc', 'nameDesc', 'reverse'], 'keep'),
        applyOrderToStack: booleanArg(args, 'applyOrderToStack', true),
        renameMode: enumArg(args.renameMode, 'renameMode', ['keep', 'sequential', 'findReplace'], 'sequential'),
        ...parseCelNumbering(args),
        find: optionalString(args, 'find'),
        replace: optionalString(args, 'replace'),
      };
      if (!hostExtras?.batchRenameCels) throw new Error('Animation cel batch rename is unavailable in this environment.');
      return { result: await hostExtras.batchRenameCels(input), mutated: true };
    }

    case 'animation.convert_cel_type': {
      const layerId = nonEmptyId(args.layerId, 'layerId');
      const targetType = args.targetType === undefined
        ? undefined : enumArg(args.targetType, 'targetType', ['group', 'single'], 'group');
      if (!hostExtras?.convertCelType) throw new Error('Animation cel type conversion is unavailable in this environment.');
      const result = await hostExtras.convertCelType({ layerId, targetType });
      return { result, mutated: result.converted };
    }

    case 'camera.get_state': {
      if (!options.hostExtras?.getCameraState) {
        return { result: { enabled: false, cameras: [] }, mutated: false };
      }
      return { result: options.hostExtras.getCameraState(), mutated: false };
    }

    case 'camera.set': {
      if (!options.hostExtras?.setCameraState) {
        throw new Error('2D camera control is unavailable in this environment.');
      }
      return { result: await options.hostExtras.setCameraState(args), mutated: true };
    }

    case 'layers.set_effects': {
      if (!options.hostExtras?.setLayerEffects) {
        throw new Error('Layer effects update is unavailable in this environment.');
      }
      const targetId = typeof args.layerId === 'string' ? args.layerId.trim() : '';
      if (!targetId) throw new Error('layerId is required.');
      const rawEffects = args.effects === null
        ? null
        : normalizeLayerEffectsMeta({
            ...(typeof args.effects === 'object' && args.effects ? (args.effects as Record<string, unknown>) : {}),
            ...(typeof args.enabled === 'boolean' ? { enabled: args.enabled } : {}),
          });
      return { result: await options.hostExtras.setLayerEffects(targetId, rawEffects), mutated: true };
    }

    default:
      throw new Error(`Unsupported MCP canvas tool: ${toolName}`);
  }
}
