import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeNaturalParallaxOffsetPx,
  getLatestNativeGamepadSnapshot,
  getLatestStylusBarrelDeg,
  subscribeNativeGamepad,
  subscribeNativeStylusAction,
  subscribeNativeStylusBarrel,
} from '../src/engine/input/androidNativeBridge';

// 1. Verify TypeScript parallax mirror matches Android native math across all 4 rotations
{
  const p0 = computeNaturalParallaxOffsetPx(Math.PI / 4, 0, 0, 254, 1.0);
  assert.ok(Math.abs(p0.dx) < 0.05 && Math.abs(p0.dy + 10) < 0.2, `ROTATION_0 mismatch: ${JSON.stringify(p0)}`);

  const p90 = computeNaturalParallaxOffsetPx(Math.PI / 4, 0, 1, 254, 1.0);
  assert.ok(Math.abs(p90.dx - 10) < 0.2 && Math.abs(p90.dy) < 0.05, `ROTATION_90 mismatch: ${JSON.stringify(p90)}`);

  const p180 = computeNaturalParallaxOffsetPx(Math.PI / 4, 0, 2, 254, 1.0);
  assert.ok(Math.abs(p180.dx) < 0.05 && Math.abs(p180.dy - 10) < 0.2, `ROTATION_180 mismatch: ${JSON.stringify(p180)}`);

  const p270 = computeNaturalParallaxOffsetPx(Math.PI / 4, 0, 3, 254, 1.0);
  assert.ok(Math.abs(p270.dx + 10) < 0.2 && Math.abs(p270.dy) < 0.05, `ROTATION_270 mismatch: ${JSON.stringify(p270)}`);
}

// 2. Verify TypeScript event bridge dispatch for stylus actions, barrel rotation & native Bluetooth gamepad
{
  const target = new EventTarget();
  (globalThis as any).window = target;

  let gotAction: any = null;
  let gotBarrel: any = null;
  let gotGamepad: any = null;
  const u1 = subscribeNativeStylusAction((ev) => { gotAction = ev; });
  const u2 = subscribeNativeStylusBarrel((ev) => { gotBarrel = ev; });
  const u3 = subscribeNativeGamepad((snap) => { gotGamepad = snap; });

  target.dispatchEvent(new CustomEvent('lumina-stylus-action', {
    detail: { vendor: 'xiaomi', button: 'spotlight', phase: 'down', keyCode: 312 },
  }));
  assert.equal(gotAction?.vendor, 'xiaomi');
  assert.equal(gotAction?.button, 'spotlight');

  target.dispatchEvent(new CustomEvent('lumina-stylus-barrel', {
    detail: { twistDeg: 145.5, tiltRad: 0.35, orientationRad: 0.8 },
  }));
  assert.equal(gotBarrel?.twistDeg, 145.5);
  assert.equal(getLatestStylusBarrelDeg(), 145.5);

  target.dispatchEvent(new CustomEvent('lumina-native-gamepad', {
    detail: {
      connected: true,
      deviceId: 5,
      name: '8BitDo Micro',
      buttons: [true, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false],
      axes: [0, -0.8, 0, 0],
    },
  }));
  assert.equal(gotGamepad?.name, '8BitDo Micro');
  assert.equal(getLatestNativeGamepadSnapshot()?.buttons[0], true);

  u1(); u2(); u3();
}

// 3. Compile and run Android JDK-only NativeBridgeSelfTest (includes StylusParallaxKalman, StylusVendorProtocol, NativeGamepadBridge)
{
  const androidDir = fileURLToPath(new URL('../android', import.meta.url));
  const srcDir = path.join(androidDir, 'src/com/luminadrift/paint');
  const testSrc = path.join(androidDir, 'test/com/luminadrift/paint/NativeBridgeSelfTest.java');
  const jdkFiles = [
    'NetworkPolicy.java',
    'CloudSyncWebDavClient.java',
    'NativeEvents.java',
    'PalmRejectionFilter.java',
    'StylusInputNormalizer.java',
    'StylusParallaxKalman.java',
    'StylusVendorProtocol.java',
    'NativeGamepadBridge.java',
    'UsbHidDialParser.java',
    'LocalBridgeServer.java',
    'LanSignalingServer.java',
  ];
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-m4c-jdk-'));
  try {
    execFileSync('javac', ['-encoding', 'UTF-8', '-d', outDir, ...jdkFiles.map((f) => path.join(srcDir, f)), testSrc], { stdio: 'pipe' });
    const stdout = execFileSync('java', ['-Dfile.encoding=UTF-8', '-cp', outDir, 'com.luminadrift.paint.NativeBridgeSelfTest'], { encoding: 'utf8' });
    const m = /PASS (\d+)/.exec(stdout);
    assert.ok(m && Number(m[1]) >= 120, `Expected >= 120 JDK checks, got: ${stdout}`);
    console.log(`Android JDK self-test: ${stdout.trim()}`);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

console.log('v19-m4c.checks.ts: ALL PASSED');
