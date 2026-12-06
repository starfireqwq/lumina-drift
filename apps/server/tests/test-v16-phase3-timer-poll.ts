import assert from 'node:assert/strict';
import { io, type Socket } from 'socket.io-client';
import * as socketParser from 'socket.io-parser';
import {
  ROOM_POLL_MAX_OPTION_LEN,
  ROOM_POLL_MAX_QUESTION_LEN,
  ROOM_TIMER_MAX_DURATION_SEC,
  ROOM_TIMER_MAX_TITLE_LEN,
  tileSocketParser,
  type RoomPollState,
  type RoomTimerState,
} from '@atelier/shared';

function nextEvent<T>(socket: Socket, event: string, predicate?: (data: T) => boolean): Promise<T> {
  return new Promise((resolve, reject) => {
    const receive = (data: T) => {
      if (predicate && !predicate(data)) return;
      clearTimeout(timeout);
      socket.off(event, receive);
      resolve(data);
    };
    const timeout = setTimeout(() => {
      socket.off(event, receive);
      reject(new Error(`Timed out waiting for ${event}`));
    }, 5000);
    socket.on(event, receive);
  });
}

async function runTest() {
  assert(process.env.DATA_DIR && process.env.PORT === '0', 'Run with the isolated test runner');
  const app = await (await import('../src/app')).buildApp();
  const sockets: Socket[] = [];

  try {
    const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    const api = async (token: string, method: string, url: string, body?: unknown) => {
      const headers = new Headers();
      if (token) headers.set('Authorization', `Bearer ${token}`);
      if (body !== undefined) headers.set('Content-Type', 'application/json');
      const response = await fetch(`${baseUrl}${url}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, data: await response.json() };
    };
    const register = async (username: string) => {
      const result = await api('', 'POST', '/api/auth/register', {
        username,
        password: 'password123',
        displayName: username,
      });
      assert.equal(result.status, 201);
      return { token: result.data.token as string, userId: result.data.user.id as string };
    };

    const alice = await register('alice_p31'); // owner
    const bob = await register('bob_p31');     // editor
    const carol = await register('carol_p31'); // viewer (read-only)
    const dave = await register('dave_p31');   // late-joining editor

    const canvasRes = await api(alice.token, 'POST', '/api/canvases', {
      title: 'TeaTimerPollRoom',
      width: 1200,
      height: 800,
    });
    assert.equal(canvasRes.status, 201);
    const canvasId = canvasRes.data.canvas.id as string;

    assert.equal((await api(bob.token, 'POST', '/api/canvases/join', { canvasId })).status, 200);
    assert.equal((await api(carol.token, 'POST', '/api/canvases/join', { canvasId })).status, 200);
    assert.equal((await api(dave.token, 'POST', '/api/canvases/join', { canvasId })).status, 200);
    assert.equal(
      (await api(alice.token, 'PATCH', `/api/canvases/${canvasId}/members/${carol.userId}/role`, { role: 'viewer' }))
        .status,
      200
    );

    const connect = async (token: string) => {
      const socket = io(baseUrl, {
        auth: { token, canvasId },
        transports: ['websocket'],
        parser: tileSocketParser(socketParser),
      });
      sockets.push(socket);
      const syncPromise = nextEvent(socket, 'collab_state_sync');
      await nextEvent(socket, 'connect');
      await syncPromise;
      return socket;
    };

    const sockAlice = await connect(alice.token);
    const sockBob = await connect(bob.token);
    const sockCarol = await connect(carol.token);

    // ------------------------------------------------------------------------
    // 1. Editor starts room timer with oversized title & duration -> clamped + broadcast
    // ------------------------------------------------------------------------
    const longTitle = '繪'.repeat(90);
    const timerStartWait = nextEvent<{ canvasId: string; timer: RoomTimerState | null }>(
      sockAlice,
      'room_timer_state',
      (p) => p.timer?.status === 'running'
    );
    sockBob.emit('room_timer_update', {
      canvasId,
      action: 'start',
      title: longTitle,
      durationSec: 999 * 60, // > 180 min
    });
    const started = await timerStartWait;
    assert(started.timer);
    assert.equal(started.timer.title.length, ROOM_TIMER_MAX_TITLE_LEN);
    assert.equal(started.timer.durationSec, ROOM_TIMER_MAX_DURATION_SEC);
    assert.equal(started.timer.startedBy.userId, bob.userId);

    // ------------------------------------------------------------------------
    // 2. Viewer cannot start/pause/reset/clear timer
    // ------------------------------------------------------------------------
    const viewerTimerErr = nextEvent<{ code: string; scope: string }>(
      sockCarol,
      'collab_error',
      (e) => e.scope === 'timer'
    );
    sockCarol.emit('room_timer_update', { canvasId, action: 'pause' });
    assert.equal((await viewerTimerErr).code, 'PERMISSION_DENIED');

    // ------------------------------------------------------------------------
    // 3. Owner can pause/resume/reset timer started by another editor
    // ------------------------------------------------------------------------
    const pauseWait = nextEvent<{ canvasId: string; timer: RoomTimerState | null }>(
      sockBob,
      'room_timer_state',
      (p) => p.timer?.status === 'paused'
    );
    sockAlice.emit('room_timer_update', { canvasId, action: 'pause' });
    const paused = await pauseWait;
    assert.equal(paused.timer?.status, 'paused');

    const resumeWait = nextEvent<{ canvasId: string; timer: RoomTimerState | null }>(
      sockBob,
      'room_timer_state',
      (p) => p.timer?.status === 'running'
    );
    sockAlice.emit('room_timer_update', { canvasId, action: 'resume' });
    assert.equal((await resumeWait).timer?.status, 'running');

    // ------------------------------------------------------------------------
    // 4. Editor creates single-select poll; viewer rejected
    // ------------------------------------------------------------------------
    const viewerPollErr = nextEvent<{ code: string; scope: string }>(
      sockCarol,
      'collab_error',
      (e) => e.scope === 'poll'
    );
    sockCarol.emit('room_poll_create', {
      canvasId,
      question: 'Viewer attempt',
      options: ['A', 'B'],
    });
    assert.equal((await viewerPollErr).code, 'PERMISSION_DENIED');

    const pollCreateWait = nextEvent<{ canvasId: string; poll: RoomPollState | null }>(
      sockAlice,
      'room_poll_state',
      (p) => Boolean(p.poll && p.poll.status === 'open')
    );
    sockBob.emit('room_poll_create', {
      canvasId,
      question: '題'.repeat(80),
      options: ['選'.repeat(60), '海洋少女', '賽博龐克', '星空咖啡廳', '森林妖精', '雨夜霓虹', '第七項應被裁切'],
      multiSelect: false,
      anonymous: false,
    });
    const createdPollEvt = await pollCreateWait;
    assert(createdPollEvt.poll);
    const pollId = createdPollEvt.poll.id;
    assert.equal(createdPollEvt.poll.question.length, ROOM_POLL_MAX_QUESTION_LEN);
    assert.equal(createdPollEvt.poll.options.length, 6);
    assert.equal(createdPollEvt.poll.options[0].text.length, ROOM_POLL_MAX_OPTION_LEN);

    // ------------------------------------------------------------------------
    // 5. Anti-ballot-stuffing & viewer vote block
    // ------------------------------------------------------------------------
    const viewerVoteErr = nextEvent<{ code: string; scope: string }>(
      sockCarol,
      'collab_error',
      (e) => e.scope === 'poll'
    );
    sockCarol.emit('room_poll_vote', {
      canvasId,
      pollId,
      optionIds: [createdPollEvt.poll.options[0].id],
    });
    assert.equal((await viewerVoteErr).code, 'PERMISSION_DENIED');

    // Bob tries to stuff duplicate + multiple options in single-select poll
    const vote1Wait = nextEvent<{ canvasId: string; poll: RoomPollState | null }>(
      sockAlice,
      'room_poll_state',
      (p) => Boolean(p.poll?.options[0].voterIds.includes(bob.userId))
    );
    sockBob.emit('room_poll_vote', {
      canvasId,
      pollId,
      optionIds: [
        createdPollEvt.poll.options[0].id,
        createdPollEvt.poll.options[0].id,
        createdPollEvt.poll.options[1].id,
      ],
    });
    const afterVote1 = (await vote1Wait).poll!;
    assert.deepEqual(afterVote1.options[0].voterIds, [bob.userId]);
    assert.deepEqual(afterVote1.options[1].voterIds, []);

    // Bob switches vote to option 1 -> option 0 cleared, option 1 has bob once
    const voteSwitchWait = nextEvent<{ canvasId: string; poll: RoomPollState | null }>(
      sockAlice,
      'room_poll_state',
      (p) => Boolean(p.poll?.options[1].voterIds.includes(bob.userId))
    );
    sockBob.emit('room_poll_vote', {
      canvasId,
      pollId,
      optionIds: [createdPollEvt.poll.options[1].id],
    });
    const afterSwitch = (await voteSwitchWait).poll!;
    assert.deepEqual(afterSwitch.options[0].voterIds, []);
    assert.deepEqual(afterSwitch.options[1].voterIds, [bob.userId]);

    // ------------------------------------------------------------------------
    // 6. Late joiner (Dave) automatically receives active timer & poll on join_canvas
    // ------------------------------------------------------------------------
    const sockDave = io(baseUrl, {
      auth: { token: dave.token, canvasId },
      transports: ['websocket'],
      parser: tileSocketParser(socketParser),
    });
    sockets.push(sockDave);
    const daveTimerPromise = nextEvent<{ canvasId: string; timer: RoomTimerState | null }>(
      sockDave,
      'room_timer_state',
      (p) => Boolean(p.timer && p.timer.status === 'running')
    );
    const davePollPromise = nextEvent<{ canvasId: string; poll: RoomPollState | null }>(
      sockDave,
      'room_poll_state',
      (p) => p.poll?.id === pollId
    );
    await nextEvent(sockDave, 'connect');
    const [daveTimer, davePoll] = await Promise.all([daveTimerPromise, davePollPromise]);
    assert.equal(daveTimer.timer?.startedBy.userId, bob.userId);
    assert.equal(davePoll.poll?.id, pollId);

    // Non-starter editor (Dave) cannot close Bob's poll
    const daveCloseErr = nextEvent<{ code: string; scope: string }>(
      sockDave,
      'collab_error',
      (e) => e.scope === 'poll'
    );
    sockDave.emit('room_poll_close', { canvasId, pollId });
    assert.equal((await daveCloseErr).code, 'PERMISSION_DENIED');

    // Owner (Alice) can close Bob's poll; subsequent votes rejected with POLL_CLOSED
    const closeWait = nextEvent<{ canvasId: string; poll: RoomPollState | null }>(
      sockDave,
      'room_poll_state',
      (p) => p.poll?.id === pollId && p.poll.status === 'closed'
    );
    sockAlice.emit('room_poll_close', { canvasId, pollId });
    assert.equal((await closeWait).poll?.status, 'closed');

    const closedVoteErr = nextEvent<{ code: string; scope: string }>(
      sockDave,
      'collab_error',
      (e) => e.scope === 'poll'
    );
    sockDave.emit('room_poll_vote', {
      canvasId,
      pollId,
      optionIds: [createdPollEvt.poll.options[1].id],
    });
    assert.equal((await closedVoteErr).code, 'POLL_CLOSED');

    // Owner clears timer -> null broadcast
    const clearWait = nextEvent<{ canvasId: string; timer: RoomTimerState | null }>(
      sockBob,
      'room_timer_state',
      (p) => p.timer === null
    );
    sockAlice.emit('room_timer_update', { canvasId, action: 'clear' });
    assert.equal((await clearWait).timer, null);

    console.log('✅ test-v16-phase3-timer-poll passed!');
  } finally {
    for (const s of sockets) s.disconnect();
    await app.close();
  }
}

runTest().catch((err) => {
  console.error('❌ test-v16-phase3-timer-poll failed:', err);
  process.exit(1);
});
