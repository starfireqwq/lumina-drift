import '../utils/enginePolyfills';
import { tweenDesk, type TweenAsk } from '../engine/inbetweenJob';

/** 自動產生中割 (engine/inbetweenJob.ts): keeps the two keys while the window is open; stopped by ending the worker */
const answer = tweenDesk();
self.onmessage = ({ data }: MessageEvent<{ id: number; ask: TweenAsk }>) => {
  try {
    const result = answer(data.ask);
    // Both guided previews and final raster frames own their buffers.
    const pixels = data.ask.do === 'look' ? (result as { pixels: Uint8Array }).pixels : result;
    self.postMessage({ id: data.id, result }, { transfer: pixels instanceof Uint8Array ? [pixels.buffer as ArrayBuffer] : [] });
  } catch (error) {
    self.postMessage({ id: data.id, error: String(error) });
  }
};
