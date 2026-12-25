import test from 'node:test';
import assert from 'node:assert/strict';
import { AnimationEngine } from '../src/engine/AnimationEngine.ts';
import {
  cycleStartCtxTime,
  resolveAudibleContextTime,
  sampleAudioClock,
  type AudioClockAnchor,
} from '../src/engine/audioClock.ts';

type Ticking = {
  tick(now: number): void;
  startClock(now: number): void;
  playing: boolean;
  clock: { at: number; frame: number; lastTick: number; shown: number };
};

const asTicking = (engine: AnimationEngine) => engine as unknown as Ticking;

function startManualPlayback(engine: AnimationEngine, length: number, fps: number, nowPerf: number) {
  engine.setFps(fps);
  engine.setLength(length);
  engine.goTo(0);
  engine.play();
  engine.pause(); // 不啟動真實 rAF，由測試精確推進時鐘
  asTicking(engine).playing = true;
  asTicking(engine).startClock(nowPerf);
}

test('2 分鐘與 4 分鐘鏡頭（24fps）在 ±300ppm 時鐘漂移下，啟用音訊主時鐘後每秒誤差為 0 格', () => {
  for (const [durationSec, ppmDrift] of [
    [120, 300],
    [240, -300],
  ] as const) {
    const fps = 24;
    const totalFrames = durationSec * fps;
    const anchor: AudioClockAnchor = {
      ctxTimeSec: 10,
      anchorFrame: 0,
      fps,
      speed: 1,
      rangeStart: 0,
      rangeEnd: totalFrames - 1,
      loop: false,
    };

    const engine = new AnimationEngine();
    engine.setPlaybackOptions({ speed: 1, dropFrames: true });
    engine.setLoop(false);
    let currentCtxSec = anchor.ctxTimeSec;
    engine.setExternalClock(() => {
      const s = sampleAudioClock(anchor, currentCtxSec);
      return { frame: s.frame, ended: s.ended };
    });

    startManualPlayback(engine, totalFrames, fps, 1000);

    for (let sec = 1; sec < durationSec; sec++) {
      // 模擬系統 performance.now() 與硬體音訊時鐘存在 ±300ppm 晶振偏差
      const driftedPerfMs = 1000 + sec * 1000 * (1 + ppmDrift * 1e-6);
      currentCtxSec = anchor.ctxTimeSec + sec;
      asTicking(engine).tick(driftedPerfMs);
      const expectedFrame = Math.min(totalFrames - 1, sec * fps);
      assert.equal(
        engine.getTime(),
        expectedFrame,
        `${durationSec}s (${ppmDrift}ppm) 第 ${sec} 秒應為 ${expectedFrame} 格`
      );
      assert.equal(engine.getIsPlaying(), true);
    }

    // 抵達終點（播完最後一格的停留時間）應準確結束並停在最後一格
    currentCtxSec = anchor.ctxTimeSec + durationSec;
    asTicking(engine).tick(1000 + durationSec * 1000 * (1 + ppmDrift * 1e-6));
    assert.equal(engine.getTime(), totalFrames - 1);
    assert.equal(engine.getIsPlaying(), false);
    engine.destroy();
  }
});

test('循環播放 20 次（全時間軸、自訂區間與中段起播）每一輪與交界誤差為 0 格', () => {
  const cases = [
    { name: '全時間軸 [0, 47]', rangeStart: 0, rangeEnd: 47, anchorFrame: 0, fps: 24 },
    { name: '自訂區間 [10, 57]', rangeStart: 10, rangeEnd: 57, anchorFrame: 10, fps: 24 },
    { name: '中段起播 25 ∈ [10, 57]', rangeStart: 10, rangeEnd: 57, anchorFrame: 25, fps: 24 },
  ];

  for (const c of cases) {
    const span = c.rangeEnd - c.rangeStart + 1;
    const anchor: AudioClockAnchor = {
      ctxTimeSec: 5.25,
      anchorFrame: c.anchorFrame,
      fps: c.fps,
      speed: 1,
      rangeStart: c.rangeStart,
      rangeEnd: c.rangeEnd,
      loop: true,
    };

    const engine = new AnimationEngine();
    engine.setLength(Math.max(80, c.rangeEnd + 1));
    engine.setLoop(true);
    engine.setRange({ start: c.rangeStart, end: c.rangeEnd });
    engine.setPlaybackOptions({ speed: 1, dropFrames: true });
    let currentCtxSec = anchor.ctxTimeSec;
    engine.setExternalClock(() => {
      const s = sampleAudioClock(anchor, currentCtxSec);
      return { frame: s.frame, ended: s.ended };
    });

    startManualPlayback(engine, Math.max(80, c.rangeEnd + 1), c.fps, 1000);
    engine.goTo(c.anchorFrame);
    asTicking(engine).startClock(1000);

    for (let cycle = 1; cycle <= 20; cycle++) {
      const cycleStartSec = cycleStartCtxTime(anchor, cycle);
      // 驗證循環前 1 毫秒仍在最後一格
      const before = sampleAudioClock(anchor, cycleStartSec - 0.001);
      assert.equal(before.frame, c.rangeEnd, `${c.name} 第 ${cycle} 輪前應停在 ${c.rangeEnd}`);
      assert.equal(before.loopCount, cycle - 1);

      // 驗證循環起點精確落在 rangeStart
      currentCtxSec = cycleStartSec;
      asTicking(engine).tick(1000 + (cycleStartSec - anchor.ctxTimeSec) * 1000);
      assert.equal(engine.getTime(), c.rangeStart, `${c.name} 第 ${cycle} 輪起點應落在 ${c.rangeStart}`);

      // 驗證中段影格
      const midOffset = Math.floor(span / 2);
      currentCtxSec = cycleStartSec + midOffset / c.fps;
      asTicking(engine).tick(1000 + (currentCtxSec - anchor.ctxTimeSec) * 1000);
      assert.equal(engine.getTime(), c.rangeStart + midOffset, `${c.name} 第 ${cycle} 輪中段錯誤`);
    }
    engine.destroy();
  }
});

test('重度卡頓（rAF 停頓 1,200ms > RESYNC_AFTER_MS）後立刻對齊音訊主時鐘，不產生永久漂移', () => {
  const fps = 24;
  const anchor: AudioClockAnchor = {
    ctxTimeSec: 0,
    anchorFrame: 0,
    fps,
    speed: 1,
    rangeStart: 0,
    rangeEnd: 239,
    loop: false,
  };
  const engine = new AnimationEngine();
  engine.setLoop(false);
  engine.setPlaybackOptions({ speed: 1, dropFrames: true });
  let currentCtxSec = 0;
  engine.setExternalClock(() => {
    const s = sampleAudioClock(anchor, currentCtxSec);
    return { frame: s.frame, ended: s.ended };
  });

  startManualPlayback(engine, 240, fps, 1000);
  currentCtxSec = 1;
  asTicking(engine).tick(2000);
  assert.equal(engine.getTime(), 24);

  // 模擬主執行緒阻塞 1,200ms
  currentCtxSec = 2.2;
  asTicking(engine).tick(3200);
  assert.equal(engine.getTime(), Math.floor(2.2 * 24), '應直接跳到 52 格與聲音對齊');

  // 驗證 tick 自動推進必須發出 byUser = false，不可誤觸發音訊重啟
  const byUserEvents: boolean[] = [];
  engine.onFrameChange((_t, byUser) => byUserEvents.push(byUser));
  currentCtxSec = 2.5;
  asTicking(engine).tick(3500);
  assert.equal(engine.getTime(), 60);
  assert.deepEqual(byUserEvents, [false]);
  engine.destroy();
});

test('無音軌或中途音軌全部靜音（externalClock 變回 null）可從目前格無縫接回系統時鐘', () => {
  const fps = 24;
  const engine = new AnimationEngine();
  engine.setLoop(false);
  engine.setPlaybackOptions({ speed: 1, dropFrames: true });
  let extActive = true;
  let extFrame = 0;
  engine.setExternalClock(() => (extActive ? { frame: extFrame, ended: false } : null));

  startManualPlayback(engine, 240, fps, 1000);
  extFrame = 30;
  asTicking(engine).tick(2250);
  assert.equal(engine.getTime(), 30);

  // 中途刪除／靜音最後一條音軌：回傳 null 後須從第 30 格接續推進，不跳回 0 格
  extActive = false;
  asTicking(engine).tick(2500); // 過了 250ms = 6 格
  assert.equal(engine.getTime(), 36);
  engine.destroy();
});

test('變速播放（×0.25/×0.5/×1.5/×2）與不掉格模式（dropFrames=false）皆不採用音訊主時鐘', () => {
  for (const speed of [0.25, 0.5, 1.5, 2] as const) {
    const engine = new AnimationEngine();
    engine.setLoop(false);
    let extCalled = 0;
    engine.setExternalClock(() => {
      extCalled++;
      return { frame: 99, ended: false };
    });
    engine.setPlaybackOptions({ speed, dropFrames: true });
    startManualPlayback(engine, 200, 10, 1000);
    // 依正常間隔推進 1 秒（單次間隔 <= RESYNC_AFTER_MS），驗證按倍率前進且不呼叫外部音訊時鐘
    for (let now = 1100; now <= 2000; now += 100) {
      asTicking(engine).tick(now);
    }
    assert.equal(extCalled, 0, `×${speed} 不應呼叫外部音訊時鐘`);
    assert.equal(engine.getTime(), Math.floor(10 * speed));
    engine.destroy();
  }

  // 不掉格模式：慢幀一次只前進一格，且不呼叫外部音訊時鐘
  const engine = new AnimationEngine();
  engine.setLoop(false);
  let extCalled = 0;
  engine.setExternalClock(() => {
    extCalled++;
    return { frame: 99, ended: false };
  });
  engine.setPlaybackOptions({ speed: 1, dropFrames: false });
  startManualPlayback(engine, 200, 10, 1000);
  asTicking(engine).tick(1500); // 晚了 5 格，仍只前進 1 格
  assert.equal(extCalled, 0);
  assert.equal(engine.getTime(), 1);
  engine.destroy();
});

test('播放中手動呼叫 goTo 跳格後會更新基準，下一拍不會閃回舊格', () => {
  const engine = new AnimationEngine();
  engine.setLoop(false);
  engine.setPlaybackOptions({ speed: 1, dropFrames: true });
  let audioTargetFrame = 5;
  engine.setExternalClock(() => ({ frame: audioTargetFrame, ended: false }));

  startManualPlayback(engine, 200, 24, 1000);
  asTicking(engine).tick(1200);
  assert.equal(engine.getTime(), 5);

  const byUserEvents: boolean[] = [];
  engine.onFrameChange((_t, byUser) => {
    byUserEvents.push(byUser);
    if (byUser) audioTargetFrame = engine.getTime();
  });

  engine.goTo(80);
  assert.equal(engine.getTime(), 80);
  assert.deepEqual(byUserEvents, [true]);

  asTicking(engine).tick(1250);
  assert.equal(engine.getTime(), 80);
  engine.destroy();
});

test('sampleAudioClock 在剛起播扣除延遲時（audioTime < ctxTimeSec）安全鉗制於起播格', () => {
  const anchor: AudioClockAnchor = {
    ctxTimeSec: 2.0,
    anchorFrame: 12,
    fps: 24,
    speed: 1,
    rangeStart: 0,
    rangeEnd: 100,
    loop: true,
  };
  const s = sampleAudioClock(anchor, 1.95);
  assert.equal(s.frame, 12);
  assert.equal(s.loopCount, 0);
  assert.equal(s.ended, false);
});

test('resolveAudibleContextTime 完整處理 suspended、getOutputTimestamp 邊界與延遲鉗制', () => {
  assert.equal(resolveAudibleContextTime(null), null);
  assert.equal(resolveAudibleContextTime({ state: 'suspended', currentTime: 5 }), null);
  assert.equal(
    resolveAudibleContextTime({
      state: 'running',
      currentTime: 5,
      getOutputTimestamp: () => ({ contextTime: 4.92 }),
    }),
    4.92
  );
  // contextTime === 0 時應忽略並改扣 outputLatency / baseLatency
  assert.equal(
    resolveAudibleContextTime({
      state: 'running',
      currentTime: 5,
      outputLatency: 0.04,
      baseLatency: 0.01,
      getOutputTimestamp: () => ({ contextTime: 0 }),
    }),
    4.96
  );
  // getOutputTimestamp 超前 currentTime 或落後超過 0.5s 時忽略
  assert.equal(
    resolveAudibleContextTime({
      state: 'running',
      currentTime: 5,
      baseLatency: 0.02,
      getOutputTimestamp: () => ({ contextTime: 5.5 }),
    }),
    4.98
  );
  assert.equal(
    resolveAudibleContextTime({
      state: 'running',
      currentTime: 5,
      baseLatency: 0.02,
      getOutputTimestamp: () => ({ contextTime: 3.0 }),
    }),
    4.98
  );
  // 超大 outputLatency（如異常驅動回報 2 秒）應鉗制於 0.5 秒
  assert.equal(
    resolveAudibleContextTime({
      state: 'running',
      currentTime: 5,
      outputLatency: 2.0,
    }),
    4.5
  );
});
