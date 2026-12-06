/**
 * Phase 3.1: 繪茶房計時器音效合成器（Web Audio API）
 * - 零外部音檔依賴，純合成悅耳三音階風鈴和弦（C5 → E5 → G5 → C6）與最後 10 秒輕柔滴答聲
 * - 內建靜音保護與環境降級（Headless / 無 AudioContext 環境安全無錯）
 */

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new Ctor();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

export function isTimerSoundSupported(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(
    window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  );
}

/**
 * 播放悅耳三音階風鈴和弦（到時提示音／試聽）
 */
export function playTimerChime(volume = 0.28): boolean {
  const ctx = getAudioContext();
  if (!ctx) return false;
  try {
    const now = ctx.currentTime + 0.02;
    const gainMaster = ctx.createGain();
    const safeVol = Math.max(0.02, Math.min(0.6, volume));
    gainMaster.gain.setValueAtTime(safeVol, now);
    gainMaster.connect(ctx.destination);

    // 溫暖風鈴三音階 + 八度清亮尾音（C5, E5, G5, C6）
    const notes = [
      { freq: 523.25, delay: 0.0, dur: 1.15, amp: 0.9 },
      { freq: 659.25, delay: 0.14, dur: 1.2, amp: 0.85 },
      { freq: 783.99, delay: 0.28, dur: 1.3, amp: 0.85 },
      { freq: 1046.5, delay: 0.46, dur: 1.5, amp: 0.7 },
    ];

    for (const note of notes) {
      const start = now + note.delay;
      const osc = ctx.createOscillator();
      const overtone = ctx.createOscillator();
      const env = ctx.createGain();
      const overtoneGain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(note.freq, start);

      overtone.type = 'triangle';
      overtone.frequency.setValueAtTime(note.freq * 2, start);
      overtoneGain.gain.setValueAtTime(0.18, start);

      env.gain.setValueAtTime(0.0001, start);
      env.gain.linearRampToValueAtTime(note.amp, start + 0.02);
      env.gain.exponentialRampToValueAtTime(0.0008, start + note.dur);

      osc.connect(env);
      overtone.connect(overtoneGain);
      overtoneGain.connect(env);
      env.connect(gainMaster);

      osc.start(start);
      overtone.start(start);
      osc.stop(start + note.dur + 0.05);
      overtone.stop(start + note.dur + 0.05);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * 最後 10 秒輕柔滴答提示音
 */
export function playTimerTick(volume = 0.14): boolean {
  const ctx = getAudioContext();
  if (!ctx) return false;
  try {
    const now = ctx.currentTime + 0.01;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    const safeVol = Math.max(0.01, Math.min(0.4, volume));

    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.exponentialRampToValueAtTime(660, now + 0.045);

    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(safeVol, now + 0.006);
    env.gain.exponentialRampToValueAtTime(0.0008, now + 0.065);

    osc.connect(env);
    env.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + 0.08);
    return true;
  } catch {
    return false;
  }
}
