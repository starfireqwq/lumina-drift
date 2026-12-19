import test from 'node:test';
import assert from 'node:assert/strict';
import { AnimationEngine, clampPlaybackSpeed } from '../src/engine/AnimationEngine.ts';

type Ticking = { tick(now: number): void; startClock(now: number): void };
const tickAt = (engine: AnimationEngine, now: number) => (engine as unknown as Ticking).tick(now);
const startAt = (engine: AnimationEngine, length: number, now: number) => {
  engine.setLength(length);
  engine.goTo(0);
  engine.play();
  engine.pause(); // keep the real clock out: ticks are driven by hand
  (engine as unknown as { playing: boolean }).playing = true;
  (engine as unknown as Ticking).startClock(now);
};

test('speed is clamped to the offered range', () => {
  assert.equal(clampPlaybackSpeed(0.01), 0.25);
  assert.equal(clampPlaybackSpeed(9), 2);
  assert.equal(clampPlaybackSpeed('x'), 1);
  assert.equal(clampPlaybackSpeed(0.5), 0.5);
});

test('half speed takes twice as long per frame (frames still dropped on a slow screen)', () => {
  const engine = new AnimationEngine();
  engine.setFps(10);
  engine.setPlaybackOptions({ speed: 0.5, dropFrames: true });
  startAt(engine, 50, 1000);
  tickAt(engine, 1150);
  assert.equal(engine.getTime(), 0);
  tickAt(engine, 1210);
  assert.equal(engine.getTime(), 1);
  tickAt(engine, 1450); // a slow screen: jumps ahead to keep time
  assert.equal(engine.getTime(), 2);
  tickAt(engine, 1650);
  assert.equal(engine.getTime(), 3);
  engine.setPlaybackOptions({ speed: 1, dropFrames: true });
  engine.pause();
});

test('without frame dropping every frame shows, one per due tick', () => {
  const engine = new AnimationEngine();
  engine.setFps(10);
  engine.setPlaybackOptions({ speed: 1, dropFrames: false });
  startAt(engine, 50, 1000);
  tickAt(engine, 1050);
  assert.equal(engine.getTime(), 0);
  tickAt(engine, 1100);
  assert.equal(engine.getTime(), 1);
  tickAt(engine, 1400); // late by 3 frames: still only the next one
  assert.equal(engine.getTime(), 2);
  tickAt(engine, 1420);
  assert.equal(engine.getTime(), 3);
  engine.setPlaybackOptions({ speed: 1, dropFrames: true });
  engine.pause();
});

test('whole-film playback runs each shot to its end, then asks for the next one', () => {
  const engine = new AnimationEngine();
  engine.setFps(10);
  engine.setPlaybackOptions({ speed: 1, dropFrames: true });
  engine.setLoop(true);
  engine.setLength(3);
  engine.setRange({ start: 1, end: 1 }); // a film ignores the range and the loop
  const lengths = [2];
  let calls = 0;
  engine.playFilm(() => {
    calls += 1;
    const next = lengths.shift();
    if (next === undefined) return false;
    engine.setLength(next);
    return true;
  });
  (engine as unknown as Ticking).startClock(1000);
  tickAt(engine, 1110);
  assert.equal(engine.getTime(), 1);
  tickAt(engine, 1210);
  assert.equal(engine.getTime(), 2);
  assert.equal(calls, 0, 'the last frame keeps its time');
  tickAt(engine, 1310);
  assert.equal(calls, 1);
  assert.equal(engine.getTime(), 0);
  assert.ok(engine.isPlayingFilm());
  tickAt(engine, 1410);
  assert.equal(engine.getTime(), 1);
  tickAt(engine, 1510);
  assert.equal(calls, 2);
  assert.equal(engine.getIsPlaying(), false);
  assert.equal(engine.isPlayingFilm(), false);
  engine.setRange(null);
});
