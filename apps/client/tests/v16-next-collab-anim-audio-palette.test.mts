import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyRoomPollVote,
  applyRoomTimerAction,
  buildGradientStopsFromColors,
  closeRoomPoll,
  computePerspectiveGridLines,
  computeTimerRemainingSec,
  createRoomPoll,
  formatAudioCueBadge,
  formatRoomPollSummary,
  getRoomPollStats,
  GRADIENT_PRESET_NAMES,
  GRADIENT_PRESETS,
  normalizeAudioCueMarkers,
  normalizeLayerRulerMeta,
  resolveRoomPollState,
  resolveRoomTimerState,
  ROOM_POLL_MAX_OPTION_LEN,
  ROOM_POLL_MAX_OPTIONS,
  ROOM_POLL_MAX_QUESTION_LEN,
  ROOM_TIMER_MAX_DURATION_SEC,
  ROOM_TIMER_MAX_TITLE_LEN,
  snapPerspectivePoint,
  upsertAudioCueMarker,
  type PerspectiveConfig,
} from '@atelier/shared';
import { buildRtcConfiguration, extractIceCandidateType } from '../src/engine/p2p/p2pSettings.ts';
import { isValidAseHeader, parseAsePalette } from '../src/utils/colorPaletteIO.ts';
import {
  checkForAppUpdate,
  compareSemVer,
  detectPlatformTarget,
  extractReleaseHighlights,
  isNewerVersion,
  parseSemVer,
  pickRecommendedReleaseAsset,
} from '../src/services/updateChecker.ts';

// Helper to construct a valid Adobe Swatch Exchange (.ase) binary buffer
function buildTestAseBuffer(): Uint8Array {
  const blocks: Uint8Array[] = [];

  const encodeUtf16BeNull = (str: string): Uint8Array => {
    const out = new Uint8Array((str.length + 1) * 2);
    const v = new DataView(out.buffer);
    for (let i = 0; i < str.length; i += 1) {
      v.setUint16(i * 2, str.charCodeAt(i), false);
    }
    v.setUint16(str.length * 2, 0, false);
    return out;
  };

  const makeBlock = (type: number, payload: Uint8Array): Uint8Array => {
    const buf = new Uint8Array(6 + payload.length);
    const v = new DataView(buf.buffer);
    v.setUint16(0, type, false);
    v.setUint32(2, payload.length, false);
    buf.set(payload, 6);
    return buf;
  };

  // Group start block (0xC001)
  const gName = encodeUtf16BeNull('Lumina Sunset');
  const gPayload = new Uint8Array(2 + gName.length);
  new DataView(gPayload.buffer).setUint16(0, 'Lumina Sunset'.length + 1, false);
  gPayload.set(gName, 2);
  blocks.push(makeBlock(0xc001, gPayload));

  const addColor = (name: string, model: string, floats: number[]) => {
    const nBytes = encodeUtf16BeNull(name);
    const payload = new Uint8Array(2 + nBytes.length + 4 + floats.length * 4 + 2);
    const v = new DataView(payload.buffer);
    v.setUint16(0, name.length + 1, false);
    payload.set(nBytes, 2);
    let off = 2 + nBytes.length;
    for (let i = 0; i < 4; i += 1) payload[off + i] = model.charCodeAt(i);
    off += 4;
    for (const f of floats) {
      v.setFloat32(off, f, false);
      off += 4;
    }
    v.setUint16(off, 0, false); // Global color type
    blocks.push(makeBlock(0x0001, payload));
  };

  addColor('Pure Red', 'RGB ', [1.0, 0.0, 0.0]);
  addColor('Cyan Ink', 'CMYK', [1.0, 0.0, 0.0, 0.0]);
  addColor('Mid Gray', 'GRAY', [0.5]);
  addColor('Lab White', 'LAB ', [1.0, 0.0, 0.0]); // L=1.0 -> 100 -> #FFFFFF

  const totalBody = blocks.reduce((acc, b) => acc + b.length, 0);
  const out = new Uint8Array(12 + totalBody);
  const hv = new DataView(out.buffer);
  out[0] = 0x41; // A
  out[1] = 0x53; // S
  out[2] = 0x45; // E
  out[3] = 0x46; // F
  hv.setUint16(4, 1, false);
  hv.setUint16(6, 0, false);
  hv.setUint32(8, blocks.length, false);
  let pos = 12;
  for (const b of blocks) {
    out.set(b, pos);
    pos += b.length;
  }
  return out;
}

test('Phase 1.3: P2P / Voice ICE configuration merges STUN defaults and custom TURN servers', () => {
  const cfg = buildRtcConfiguration({
    turnServers: [
      { urls: 'turn:relay.example.com:3478, turns:relay.example.com:5349', username: 'u1', credential: 'p1' },
    ],
  });
  assert.ok(Array.isArray(cfg.iceServers) && cfg.iceServers.length >= 2);
  const turnEntry = cfg.iceServers.find((s) => Array.isArray(s.urls));
  assert.ok(turnEntry);
  assert.deepEqual(turnEntry.urls, ['turn:relay.example.com:3478', 'turns:relay.example.com:5349']);
  assert.equal(turnEntry.username, 'u1');
  assert.equal(turnEntry.credential, 'p1');
  assert.equal(extractIceCandidateType('candidate:1 1 udp 2122260223 192.168.1.2 54321 typ relay raddr 0.0.0.0'), 'relay');
});

test('Phase 2.2: Lip-sync cue markers normalize, upsert, and format badges', () => {
  const markers = normalizeAudioCueMarkers([
    { id: 'b', frame: 18, label: 'Wow', mouthShape: 'O' },
    { id: 'a', frame: 4, label: 'Ah', mouthShape: 'A' },
  ]);
  assert.deepEqual(markers.map((m) => m.frame), [4, 18]);
  assert.equal(formatAudioCueBadge(markers[0]), '[A] Ah');
  const updated = upsertAudioCueMarker(markers, { frame: 10, label: 'Hmm', mouthShape: 'closed' });
  assert.equal(updated.length, 3);
  assert.equal(updated[1].frame, 10);
});

test('Phase 3.1: Room timer state machine enforces limits, roles, pause/resume, and auto-finish', () => {
  const now = 1_700_000_000_000;
  // Viewer / read-only cannot start
  const denied = applyRoomTimerAction({
    current: null,
    action: 'start',
    actor: { userId: 'viewer1', displayName: 'Viewer' },
    canEdit: false,
    canManage: false,
    durationSec: 600,
    nowMs: now,
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.errorCode, 'PERMISSION_DENIED');

  // Editor starts with oversized title & duration -> clamped
  const started = applyRoomTimerAction({
    current: null,
    action: 'start',
    actor: { userId: 'ed1', displayName: 'Editor' },
    canEdit: true,
    canManage: false,
    title: '畫'.repeat(100),
    durationSec: 500 * 60,
    nowMs: now,
  });
  assert.equal(started.ok, true);
  assert.ok(started.state);
  assert.equal(started.state.title.length, ROOM_TIMER_MAX_TITLE_LEN);
  assert.equal(started.state.durationSec, ROOM_TIMER_MAX_DURATION_SEC);
  assert.equal(computeTimerRemainingSec(started.state, now + 60_000), ROOM_TIMER_MAX_DURATION_SEC - 60);

  // Another non-admin editor cannot pause someone else's running timer
  const otherPause = applyRoomTimerAction({
    current: started.state,
    action: 'pause',
    actor: { userId: 'ed2', displayName: 'Other' },
    canEdit: true,
    canManage: false,
    nowMs: now + 30_000,
  });
  assert.equal(otherPause.ok, false);

  // Host/Admin can pause & resume & clear any timer
  const hostPause = applyRoomTimerAction({
    current: started.state,
    action: 'pause',
    actor: { userId: 'owner1', displayName: 'Host' },
    canEdit: true,
    canManage: true,
    nowMs: now + 30_000,
  });
  assert.equal(hostPause.ok, true);
  assert.equal(hostPause.state?.status, 'paused');
  assert.equal(hostPause.state?.remainingSec, ROOM_TIMER_MAX_DURATION_SEC - 30);

  // Auto-finish after endsAtMs passes
  const finished = resolveRoomTimerState(started.state, now + ROOM_TIMER_MAX_DURATION_SEC * 1000 + 500);
  assert.equal(finished?.status, 'finished');
  assert.equal(finished?.remainingSec, 0);
});

test('Phase 3.1: Room poll enforces lengths, anti-ballot-stuffing, expiry, and permissions', () => {
  const now = 1_700_000_000_000;
  const created = createRoomPoll({
    current: null,
    question: 'Q'.repeat(90),
    options: ['A'.repeat(60), 'B', 'C', 'D', 'E', 'F', 'G-overflow'],
    multiSelect: false,
    anonymous: false,
    durationSec: 120,
    actor: { userId: 'ed1', displayName: 'Alice' },
    canEdit: true,
    canManage: false,
    nowMs: now,
  });
  assert.equal(created.ok, true);
  assert.ok(created.state);
  assert.equal(created.state.question.length, ROOM_POLL_MAX_QUESTION_LEN);
  assert.equal(created.state.options.length, ROOM_POLL_MAX_OPTIONS);
  assert.equal(created.state.options[0].text.length, ROOM_POLL_MAX_OPTION_LEN);

  // Ballot stuffing attempt in single-select mode
  const v1 = applyRoomPollVote({
    current: created.state,
    pollId: created.state.id,
    voterId: 'u2',
    optionIds: ['opt_1', 'opt_1', 'opt_2'],
    canVote: true,
    nowMs: now + 1000,
  });
  assert.equal(v1.ok, true);
  assert.deepEqual(v1.state?.options[0].voterIds, ['u2']);
  assert.deepEqual(v1.state?.options[1].voterIds, []);

  // Switch vote
  const v2 = applyRoomPollVote({
    current: v1.state,
    pollId: created.state.id,
    voterId: 'u2',
    optionIds: ['opt_2'],
    canVote: true,
    nowMs: now + 2000,
  });
  assert.deepEqual(v2.state?.options[0].voterIds, []);
  assert.deepEqual(v2.state?.options[1].voterIds, ['u2']);
  const stats = getRoomPollStats(v2.state!);
  assert.equal(stats.totalVotes, 1);
  assert.equal(stats.uniqueVoterCount, 1);
  assert.equal(stats.optionPercents.opt_2, 100);
  assert.ok(formatRoomPollSummary(v2.state!).includes('[Poll]'));

  // Non-creator non-admin cannot close
  const denyClose = closeRoomPoll({
    current: v2.state,
    pollId: created.state.id,
    actorUserId: 'u2',
    canManage: false,
    nowMs: now + 3000,
  });
  assert.equal(denyClose.ok, false);

  // Auto-close after durationSec expires
  const expired = resolveRoomPollState(v2.state, now + 121_000);
  assert.equal(expired?.status, 'closed');
});

test('Phase 3.2: Isometric 30° ruler snapping, forced single-axis lock, grid lines, and serialization', () => {
  const isoCfg: PerspectiveConfig = {
    mode: 'isometric',
    horizonY: 500,
    vp1: { x: 100, y: 500 },
    vp2: { x: 900, y: 500 },
    vp3: { x: 500, y: 1200 },
    vpLocked: true,
    lockedAxis: 'auto',
    grid: { enabled: true, planes: { xy: true, xz: true, yz: false }, spacing: 60 },
  };
  const anchor = { x: 400, y: 400 };
  const cos30 = Math.cos(Math.PI / 6);
  const sin30 = Math.sin(Math.PI / 6);

  // Move roughly along +30° axis
  const snapped30 = snapPerspectivePoint({ x: anchor.x + 87, y: anchor.y + 52 }, anchor, isoCfg);
  assert.equal(snapped30.snapped, true);
  assert.equal(snapped30.axisLabel, 'VP1');
  const dx = snapped30.point.x - anchor.x;
  const dy = snapped30.point.y - anchor.y;
  const ratio = dy / dx;
  assert.ok(Math.abs(ratio - sin30 / cos30) < 1e-5);

  // Force Vertical axis even when moving horizontally
  const forcedVert = snapPerspectivePoint(
    { x: anchor.x + 120, y: anchor.y + 40 },
    anchor,
    { ...isoCfg, lockedAxis: 'Vertical' },
  );
  assert.equal(forcedVert.snapped, true);
  assert.equal(forcedVert.axisLabel, 'Vertical');
  assert.ok(Math.abs(forcedVert.point.x - anchor.x) < 1e-6);
  assert.ok(Math.abs(forcedVert.point.y - (anchor.y + 40)) < 1e-6);

  // Isometric grid generates clipped canvas lines across full height
  const gridLines = computePerspectiveGridLines(isoCfg, 1000, 800);
  assert.ok(gridLines.length > 10);
  assert.ok(gridLines.some((l) => l.plane === 'xz'));
  assert.ok(gridLines.some((l) => l.plane === 'xy'));

  // Layer ruler normalization preserves isometric, vpLocked, and lockedAxis
  const norm = normalizeLayerRulerMeta({
    mode: 'perspective',
    enabled: true,
    scope: 'target_layer',
    perspective: isoCfg,
  });
  assert.equal(norm?.perspective?.mode, 'isometric');
  assert.equal(norm?.perspective?.vpLocked, true);
  assert.equal(norm?.perspective?.lockedAxis, 'auto');
});

test('Phase 3.2: 10 curated gradient presets & palette-to-gradient luminance ramp', () => {
  assert.equal(GRADIENT_PRESET_NAMES.length, 10);
  for (const name of GRADIENT_PRESET_NAMES) {
    const stops = GRADIENT_PRESETS[name];
    assert.ok(stops.length >= 2, `preset ${name} has >=2 stops`);
    assert.equal(stops[0].offset, 0);
    assert.equal(stops[stops.length - 1].offset, 1);
  }
  const built = buildGradientStopsFromColors(['#FFFFFF', '#111111', '#6688CC']);
  assert.equal(built.length, 3);
  assert.equal(built[0].color, '#111111');
  assert.equal(built[0].offset, 0);
  assert.equal(built[2].color, '#ffffff');
  assert.equal(built[2].offset, 1);
});

test('Phase 4.1: Adobe .ase binary palette parser handles RGB, CMYK, GRAY, LAB, and invalid headers', () => {
  const aseBytes = buildTestAseBuffer();
  assert.equal(isValidAseHeader(aseBytes), true);
  const parsed = parseAsePalette(aseBytes);
  assert.equal(parsed.name, 'Lumina Sunset');
  assert.equal(parsed.colors.length, 4);
  assert.deepEqual(parsed.colors[0], { hex: '#FF0000', name: 'Pure Red' });
  assert.deepEqual(parsed.colors[1], { hex: '#00FFFF', name: 'Cyan Ink' });
  assert.deepEqual(parsed.colors[2], { hex: '#808080', name: 'Mid Gray' });
  assert.deepEqual(parsed.colors[3], { hex: '#FFFFFF', name: 'Lab White' });

  // Invalid header safely returns empty
  const bogus = new TextEncoder().encode('NOT_ASE_FILE_123456');
  assert.equal(isValidAseHeader(bogus), false);
  assert.deepEqual(parseAsePalette(bogus), { name: '', colors: [] });
});

test('Phase 4.2: SemVer comparison, platform asset picker, highlights, and update checker fetch', async () => {
  assert.deepEqual(parseSemVer('v1.6.0-beta.2'), { major: 1, minor: 6, patch: 0, prerelease: 'beta.2' });
  assert.equal(compareSemVer('1.6.0', '1.5.9'), 1);
  assert.equal(compareSemVer('1.6.0', '1.6.0-beta.1'), 1);
  assert.equal(compareSemVer('v1.5.9', '1.5.9'), 0);
  assert.equal(isNewerVersion('v1.6.0', '1.5.9'), true);
  assert.equal(isNewerVersion('v1.5.9', '1.5.9'), false);
  assert.equal(isNewerVersion('v1.5.8', '1.5.9'), false);

  assert.equal(detectPlatformTarget('Mozilla/5.0 (Linux; Android 14)', 'Linux armv8l', false), 'android-apk');
  assert.equal(detectPlatformTarget('Mozilla/5.0 (Windows NT 10.0) Electron/34', 'Win32', true), 'windows-setup');
  assert.equal(detectPlatformTarget('Mozilla/5.0 (Macintosh; Intel Mac OS X) Electron/34', 'MacIntel', true), 'macos-x64');

  const assets = [
    { name: 'Lumina-Drift-Setup-1.6.0.exe', downloadUrl: 'https://example.com/setup.exe', size: 100 },
    { name: 'Lumina-Drift-1.6.0-arm64.pkg', downloadUrl: 'https://example.com/arm64.pkg', size: 100 },
    { name: 'Lumina-Drift-1.6.0-x64.pkg', downloadUrl: 'https://example.com/x64.pkg', size: 100 },
    { name: 'Lumina-Drift-1.6.0.apk', downloadUrl: 'https://example.com/app.apk', size: 100 },
    { name: 'Lumina-Drift-1.6.0-web.zip', downloadUrl: 'https://example.com/web.zip', size: 100 },
  ];
  assert.equal(pickRecommendedReleaseAsset(assets, 'windows-setup')?.name, 'Lumina-Drift-Setup-1.6.0.exe');
  assert.equal(pickRecommendedReleaseAsset(assets, 'macos-arm64')?.name, 'Lumina-Drift-1.6.0-arm64.pkg');
  assert.equal(pickRecommendedReleaseAsset(assets, 'macos-x64')?.name, 'Lumina-Drift-1.6.0-x64.pkg');
  assert.equal(pickRecommendedReleaseAsset(assets, 'android-apk')?.name, 'Lumina-Drift-1.6.0.apk');
  assert.equal(pickRecommendedReleaseAsset(assets, 'web-zip')?.name, 'Lumina-Drift-1.6.0-web.zip');

  const highlights = extractReleaseHighlights('## Release v1.6.0\n- **Room Timer** with chime\n- Isometric 30° ruler\n- Adobe .ase import', 3);
  assert.equal(highlights.length, 3);
  assert.equal(highlights[0], 'Room Timer with chime');

  const mockFetch = (async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      tag_name: 'v1.6.0',
      name: 'Lumina Drift v1.6.0',
      html_url: 'https://github.com/starfireqwq/lumina-drift/releases/tag/v1.6.0',
      body: '- Floating draw timer & live room poll\n- Isometric 30° ruler',
      published_at: '2026-12-07T00:00:00Z',
      assets: [
        { name: 'Lumina-Drift-Setup-1.6.0.exe', browser_download_url: 'https://github.com/starfireqwq/lumina-drift/releases/download/v1.6.0/Lumina-Drift-Setup-1.6.0.exe', size: 1024 },
      ],
    }),
  })) as unknown as typeof fetch;

  const res = await checkForAppUpdate({
    force: true,
    currentVersion: '1.5.9',
    platform: 'windows-setup',
    fetchImpl: mockFetch,
  });
  assert.equal(res.status, 'update-available');
  assert.equal(res.hasUpdate, true);
  assert.equal(res.latestVersion, '1.6.0');
  assert.equal(res.recommendedAsset?.name, 'Lumina-Drift-Setup-1.6.0.exe');
});
