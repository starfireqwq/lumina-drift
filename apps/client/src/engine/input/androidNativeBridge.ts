/**
 * v1.9.0 M4c — TypeScript Bridge for Android Native Stylus Pro & Bluetooth Gamepad
 *
 * Bridges native events emitted by MainActivity / LuminaWebView / NativeGamepadBridge:
 * - `lumina-stylus-action` (Xiaomi Focus Pen Binder, Vivo reflection, generic stylus barrel buttons)
 * - `lumina-stylus-barrel` (Barrel rotation twistDeg 0..360 + tilt/orientation)
 * - `lumina-native-gamepad` (16-button + 4-axis Bluetooth controller snapshot)
 */
import type { GamepadSnapshot } from './gamepadMapping';

export type StylusVendor = 'xiaomi' | 'vivo' | 'generic';
export type StylusButtonName = 'primary' | 'secondary' | 'tertiary' | 'tail' | 'spotlight';
export type StylusActionPhase = 'down' | 'up' | 'double_tap';

export interface NativeStylusActionEvent {
  vendor: StylusVendor;
  button: StylusButtonName;
  phase: StylusActionPhase;
  keyCode: number;
}

export interface NativeStylusBarrelEvent {
  twistDeg: number;
  tiltRad: number;
  orientationRad: number;
}

export interface NativeGamepadSnapshot extends GamepadSnapshot {
  connected: boolean;
  deviceId: number;
  name: string;
}

export interface StylusProConfig {
  parallaxMm?: number;
  lowLatencyInk?: boolean;
  horizonMs?: number;
  inkColor?: string;
  inkWidth?: number;
}

export interface StylusProStatus {
  ok: boolean;
  parallaxMm: number;
  lowLatencyInk: boolean;
  vendorBridge: {
    vendor: StylusVendor;
    xiaomiBinder?: boolean;
    vivoReflection?: boolean;
  };
}

interface AtelierMobileBridgeV3 {
  isAndroid?: boolean;
  bridgeVersion?: number;
  setStylusProConfig?: (cfg: StylusProConfig) => Promise<StylusProStatus>;
  getNativeGamepadState?: (deadzone?: number) => Promise<NativeGamepadSnapshot>;
}

function getMobileBridge(): AtelierMobileBridgeV3 | null {
  if (typeof window === 'undefined') return null;
  const b = (window as unknown as { atelierMobile?: AtelierMobileBridgeV3 }).atelierMobile;
  return b && b.isAndroid ? b : null;
}

export function isAndroidStylusProAvailable(): boolean {
  const b = getMobileBridge();
  return Boolean(b && (b.bridgeVersion ?? 0) >= 3 && typeof b.setStylusProConfig === 'function');
}

export async function configureAndroidStylusPro(cfg: StylusProConfig): Promise<StylusProStatus | null> {
  const b = getMobileBridge();
  if (!b?.setStylusProConfig) return null;
  return b.setStylusProConfig(cfg);
}

export async function queryAndroidGamepadState(deadzone?: number): Promise<NativeGamepadSnapshot | null> {
  const b = getMobileBridge();
  if (!b?.getNativeGamepadState) return null;
  return b.getNativeGamepadState(deadzone);
}

let latestNativeGamepad: NativeGamepadSnapshot | null = null;
let latestBarrelDeg = 0;

export function getLatestNativeGamepadSnapshot(): NativeGamepadSnapshot | null {
  return latestNativeGamepad?.connected ? latestNativeGamepad : null;
}

export function getLatestStylusBarrelDeg(): number {
  return latestBarrelDeg;
}

/** The pen's barrel rotation: what the browser reports, else what the Android app last sent */
export function penTwist(ev: { twist?: number; pointerType?: string }): number {
  return ev.twist || (ev.pointerType === 'pen' ? latestBarrelDeg : 0);
}

export function subscribeNativeStylusAction(handler: (ev: NativeStylusActionEvent) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const wrapped = (event: Event) => {
    const detail = (event as CustomEvent<NativeStylusActionEvent>).detail;
    if (detail && typeof detail.button === 'string' && typeof detail.phase === 'string') {
      handler(detail);
    }
  };
  window.addEventListener('lumina-stylus-action', wrapped);
  return () => window.removeEventListener('lumina-stylus-action', wrapped);
}

export function subscribeNativeStylusBarrel(handler: (ev: NativeStylusBarrelEvent) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const wrapped = (event: Event) => {
    const detail = (event as CustomEvent<NativeStylusBarrelEvent>).detail;
    if (detail && typeof detail.twistDeg === 'number' && Number.isFinite(detail.twistDeg)) {
      latestBarrelDeg = detail.twistDeg;
      handler(detail);
    }
  };
  window.addEventListener('lumina-stylus-barrel', wrapped);
  return () => window.removeEventListener('lumina-stylus-barrel', wrapped);
}

export function subscribeNativeGamepad(handler: (snapshot: NativeGamepadSnapshot) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const wrapped = (event: Event) => {
    const detail = (event as CustomEvent<NativeGamepadSnapshot>).detail;
    if (detail && Array.isArray(detail.buttons) && Array.isArray(detail.axes)) {
      latestNativeGamepad = detail;
      handler(detail);
    }
  };
  window.addEventListener('lumina-native-gamepad', wrapped);
  return () => window.removeEventListener('lumina-native-gamepad', wrapped);
}

/**
 * Pure mirror of StylusParallaxKalman.computeParallaxOffset for client-side preview & calibration UI.
 */
export function computeNaturalParallaxOffsetPx(
  tiltRad: number,
  orientationRad: number,
  rotationQuarterTurns: 0 | 1 | 2 | 3,
  dpi: number,
  glassOffsetMm: number,
): { dx: number; dy: number } {
  if (!Number.isFinite(tiltRad) || !Number.isFinite(orientationRad) || !Number.isFinite(glassOffsetMm)) {
    return { dx: 0, dy: 0 };
  }
  const glass = Math.max(-4, Math.min(4, glassOffsetMm));
  const tilt = Math.max(0, Math.min(Math.PI * 0.44, tiltRad));
  if (Math.abs(glass) < 0.001 || tilt < 0.01) return { dx: 0, dy: 0 };

  const offsetMm = glass * Math.tan(tilt);
  const natX = Math.sin(orientationRad) * offsetMm;
  const natY = -Math.cos(orientationRad) * offsetMm;
  let rx = natX;
  let ry = natY;
  const r = rotationQuarterTurns & 3;
  if (r === 1) { rx = -natY; ry = natX; }
  else if (r === 2) { rx = -natX; ry = -natY; }
  else if (r === 3) { rx = natY; ry = -natX; }

  const pxPerMm = (Number.isFinite(dpi) && dpi > 40 ? dpi : 264) / 25.4;
  return {
    dx: Math.max(-28, Math.min(28, rx * pxPerMm)),
    dy: Math.max(-28, Math.min(28, ry * pxPerMm)),
  };
}
