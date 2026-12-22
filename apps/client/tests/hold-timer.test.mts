import assert from 'node:assert/strict';
import test from 'node:test';
import { startHoldTimer } from '../src/engine/holdTimer.ts';

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const stuck = (ms: number) => { const end = performance.now() + ms; while (performance.now() < end); };

test('a finger held still counts after the set time', async () => {
  let held = 0;
  startHoldTimer(30, () => { held++; }, () => {});
  for (let i = 0; i < 100 && !held; i++) await wait(20); // a busy computer makes it look again
  await wait(60);
  assert.equal(held, 1);
});

test('after a stuck screen a waiting movement still clears the timer', async () => {
  let timer: ReturnType<typeof setTimeout> | undefined, held = 0;
  startHoldTimer(30, () => { held++; }, (next) => { timer = next; });
  stuck(200);
  setTimeout(() => clearTimeout(timer), 5); // the movement that was waiting in line
  await wait(200);
  assert.equal(held, 0);
});

test('a finger really held still through a stuck screen counts a moment later', async () => {
  let held = 0;
  startHoldTimer(30, () => { held++; }, () => {});
  stuck(200);
  await wait(900); // a busy computer may look again more than once
  assert.equal(held, 1);
});
