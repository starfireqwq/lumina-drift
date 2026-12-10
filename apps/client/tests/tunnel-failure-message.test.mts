import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tunnelFailureMessage } from '../src/utils/tunnelFailure.ts';

const texts = {
  tunnelStartFailed: 'generic', tunnelFailServer: 'server', tunnelFailMissing: 'missing', tunnelFailBlocked: 'blocked',
  tunnelFailExited: 'exited', tunnelFailTimeout: 'timeout', tunnelFailRateLimited: 'rate',
};

test('names the reason a Cloudflare tunnel did not start', () => {
  assert.equal(tunnelFailureMessage(texts, undefined), 'generic');
  assert.equal(tunnelFailureMessage(texts, {}), 'generic');
  assert.equal(tunnelFailureMessage(texts, { reason: 'server' }), 'server');
  assert.equal(tunnelFailureMessage(texts, { reason: 'missing', error: 'spawn cloudflared.exe ENOENT' }), 'missing');
  assert.equal(tunnelFailureMessage(texts, { reason: 'timeout', error: 'x' }), 'timeout');
  assert.equal(tunnelFailureMessage(texts, { reason: 'rateLimited' }), 'rate');
});

test('adds cloudflared\'s own error line when it quit or was blocked', () => {
  assert.equal(tunnelFailureMessage(texts, { reason: 'exited', error: 'failed to request quick Tunnel' }), 'exited（failed to request quick Tunnel）');
  assert.equal(tunnelFailureMessage(texts, { reason: 'blocked', error: 'spawn UNKNOWN' }), 'blocked（spawn UNKNOWN）');
  assert.equal(tunnelFailureMessage(texts, { reason: 'exited', error: '  ' }), 'exited');
});
