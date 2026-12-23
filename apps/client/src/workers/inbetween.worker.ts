import '../utils/enginePolyfills';
import { tweenDesk, type TweenAsk } from '../engine/inbetweenJob';

/** 自動產生中割 (engine/inbetweenJob.ts): keeps the two keys while the window is open; stopped by ending the worker */
const answer = tweenDesk();
self.onmessage = ({ data }: MessageEvent<{ id: number; ask: TweenAsk }>) => {
  try {
    const result = answer(data.ask);
    self.postMessage({ id: data.id, result }, { transfer: result instanceof Uint8Array ? [result.buffer as ArrayBuffer] : [] });
  } catch (error) {
    self.postMessage({ id: data.id, error: String(error) });
  }
};
