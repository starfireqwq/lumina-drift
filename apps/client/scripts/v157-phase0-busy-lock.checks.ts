import assert from 'node:assert/strict';
import {
  CanvasBusyLock,
  resolveBusyLockKeyAction,
  type CanvasBusyMessageKey,
} from '../src/services/canvasBusyLock';
import { translations, type Language } from '../src/locales/all';

console.log('--- Running v1.5.7 Phase 0 CanvasBusyLock Unit Checks ---');

function createManualClock(initialMs = 1_000) {
  let nowMs = initialMs;
  let nextTimerId = 1;
  const timers = new Map<number, { due: number; fn: () => void }>();

  return {
    clock: {
      now: () => nowMs,
      setTimeout: (fn: () => void, ms: number) => {
        const id = nextTimerId++;
        timers.set(id, { due: nowMs + ms, fn });
        return id as unknown as ReturnType<typeof globalThis.setTimeout>;
      },
      clearTimeout: (id: ReturnType<typeof globalThis.setTimeout>) => {
        timers.delete(id as unknown as number);
      },
    },
    advance(ms: number) {
      nowMs += ms;
      for (const [id, item] of Array.from(timers.entries())) {
        if (item.due <= nowMs) {
          timers.delete(id);
          item.fn();
        }
      }
    },
    pendingTimerCount: () => timers.size,
  };
}

async function run() {
  // 1. Reentrant lock lifecycle, priority ordering, idempotent release
  {
    const { clock, pendingTimerCount } = createManualClock(10_000);
    const lock = new CanvasBusyLock(clock);
    let notifications = 0;
    const unsub = lock.subscribe(() => {
      notifications += 1;
    });

    assert.equal(lock.isLocked(), false);
    assert.equal(lock.getSnapshot().locked, false);
    assert.equal(lock.getSnapshot().primary, null);

    const hSwitch = lock.acquire({
      reason: 'canvas-switch',
      progress: 10,
      detail: 'Canvas A',
    });
    assert.equal(lock.isLocked(), true);
    assert.equal(lock.hasReason('canvas-switch'), true);
    assert.equal(lock.getSnapshot().activeCount, 1);
    assert.equal(lock.getSnapshot().primary?.reason, 'canvas-switch');
    assert.equal(lock.getSnapshot().primary?.progress, 10);

    // Acquire higher-priority reason concurrently (reentrant)
    const hOpen = lock.acquire({
      reason: 'project-open',
      messageKey: 'projectParse',
      progress: 42.6,
      detail: 'scene.lumina',
    });
    assert.equal(lock.getSnapshot().activeCount, 2);
    assert.equal(lock.getSnapshot().primary?.reason, 'project-open');
    assert.equal(lock.getSnapshot().primary?.progress, 43);
    assert.equal(lock.getSnapshot().primary?.messageKey, 'projectParse');

    // Progress clamping and no-op update deduplication
    const countBefore = notifications;
    hOpen.update({ progress: 43, messageKey: 'projectParse' });
    assert.equal(notifications, countBefore, 'Identical update must not emit redundant notifications');
    hOpen.update({ progress: 150 });
    assert.equal(lock.getSnapshot().primary?.progress, 100);
    hOpen.update({ progress: -20 });
    assert.equal(lock.getSnapshot().primary?.progress, 0);

    // Releasing one token keeps lock held by remaining token
    hOpen.release();
    hOpen.release(); // idempotent
    assert.equal(hOpen.isActive(), false);
    assert.equal(lock.isLocked(), true);
    assert.equal(lock.getSnapshot().activeCount, 1);
    assert.equal(lock.getSnapshot().primary?.reason, 'canvas-switch');

    // Releasing final token unlocks cleanly and clears timeout timers
    hSwitch.release();
    assert.equal(lock.isLocked(), false);
    assert.equal(lock.getSnapshot().activeCount, 0);
    assert.equal(lock.getSnapshot().primary, null);
    assert.equal(pendingTimerCount(), 0);
    unsub();
  }

  // 2. withLock guarantees release on both success and thrown errors
  {
    const { clock } = createManualClock(20_000);
    const lock = new CanvasBusyLock(clock);

    const okResult = await lock.withLock({ reason: 'image-import', progress: 0 }, async (h) => {
      assert.equal(lock.isLocked(), true);
      h.update({ progress: 68 });
      assert.equal(lock.getSnapshot().primary?.progress, 68);
      return 'imported';
    });
    assert.equal(okResult, 'imported');
    assert.equal(lock.isLocked(), false);

    await assert.rejects(
      () =>
        lock.withLock({ reason: 'export-critical', progress: 5 }, async () => {
          assert.equal(lock.isLocked(), true);
          throw new Error('disk full');
        }),
      /disk full/,
    );
    assert.equal(lock.isLocked(), false, 'withLock must always release on rejection');
  }

  // 3. Timeout detection, safe retry, and cancel escape hatch
  {
    const { clock, advance, pendingTimerCount } = createManualClock(30_000);
    const lock = new CanvasBusyLock(clock);
    let retried = 0;
    let cancelled = 0;

    lock.acquire({
      reason: 'room-hydrate',
      progress: 25,
      timeoutMs: 1_000,
      onRetry: () => {
        retried += 1;
      },
      onCancel: () => {
        cancelled += 1;
      },
    });

    assert.equal(lock.getSnapshot().timedOut, false);
    advance(900);
    assert.equal(lock.getSnapshot().timedOut, false);
    advance(200);
    assert.equal(lock.getSnapshot().timedOut, true);
    assert.equal(lock.getSnapshot().primary?.canRetry, true);
    assert.equal(lock.getSnapshot().primary?.canCancel, true);

    // Retry resets timeout clock and invokes onRetry
    assert.equal(lock.triggerRetry(), true);
    assert.equal(retried, 1);
    assert.equal(lock.getSnapshot().timedOut, false);

    // Timeout again, then escape via cancel
    advance(1_100);
    assert.equal(lock.getSnapshot().timedOut, true);
    assert.equal(lock.triggerCancel(), true);
    assert.equal(cancelled, 1);
    assert.equal(lock.isLocked(), false);
    assert.equal(pendingTimerCount(), 0);
  }

  // 4. Global capture-phase key blocking decision matrix
  {
    // Unlocked: always allow
    assert.equal(
      resolveBusyLockKeyAction({ locked: false, timedOut: false, canCancel: false, key: 'z', ctrlKey: true }),
      'allow',
    );
    // Locked: block Ctrl+Z, Ctrl+Y, Ctrl+S, B, Space, ArrowRight
    for (const sample of [
      { key: 'z', ctrlKey: true },
      { key: 'y', ctrlKey: true },
      { key: 's', ctrlKey: true },
      { key: 'o', ctrlKey: true },
      { key: 'b' },
      { key: ' ' },
      { key: 'ArrowRight' },
      { key: 'Delete' },
    ]) {
      assert.equal(
        resolveBusyLockKeyAction({ locked: true, timedOut: false, canCancel: false, ...sample }),
        'block',
        `Expected key ${sample.key} to be blocked during busy lock`,
      );
    }
    // Locked + inside overlay: allow Tab/Enter/Space for accessible escape button activation
    assert.equal(
      resolveBusyLockKeyAction({
        locked: true,
        timedOut: true,
        canCancel: true,
        key: 'Enter',
        targetInsideOverlay: true,
      }),
      'allow',
    );
    // Escape cancels only when timed out or explicitly cancellable
    assert.equal(
      resolveBusyLockKeyAction({ locked: true, timedOut: false, canCancel: false, key: 'Escape' }),
      'block',
    );
    assert.equal(
      resolveBusyLockKeyAction({ locked: true, timedOut: true, canCancel: false, key: 'Escape' }),
      'cancel-escape',
    );
  }

  // 5. Four-locale busyLock copy coverage
  {
    const locales: Language[] = ['zh-TW', 'zh-CN', 'en-US', 'ja-JP'];
    const stageKeys: CanvasBusyMessageKey[] = [
      'projectOpen',
      'projectParse',
      'projectRestore',
      'imageImport',
      'roomHydrate',
      'roomReplay',
      'canvasSwitch',
      'exportCritical',
      'exportSave',
      'exportAnimation',
      'webglRecovery',
    ];
    for (const lang of locales) {
      const copy = translations[lang].busyLock;
      assert.ok(copy.title.trim().length > 0, `[${lang}] busyLock.title missing`);
      assert.ok(copy.inputLockedHint.trim().length > 0, `[${lang}] busyLock.inputLockedHint missing`);
      assert.ok(copy.timeoutTitle.trim().length > 0, `[${lang}] busyLock.timeoutTitle missing`);
      assert.ok(copy.timeoutHint.trim().length > 0, `[${lang}] busyLock.timeoutHint missing`);
      assert.ok(copy.retry.trim().length > 0, `[${lang}] busyLock.retry missing`);
      assert.ok(copy.cancel.trim().length > 0, `[${lang}] busyLock.cancel missing`);
      assert.ok(copy.cancelOperation.trim().length > 0, `[${lang}] busyLock.cancelOperation missing`);
      for (const k of stageKeys) {
        assert.ok(copy.stages[k]?.trim().length > 0, `[${lang}] busyLock.stages.${k} missing`);
      }
    }
  }

  console.log('✓ All v1.5.7 Phase 0 CanvasBusyLock unit checks passed.');
}

void run();
