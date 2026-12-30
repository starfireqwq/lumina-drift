import '../utils/enginePolyfills';
import { SketchCleanupPipeline, type CleanupSource, type SketchCleanupParams } from '../engine/sketchCleanup';

export interface CleanupJob {
  id: number;
  source?: CleanupSource;
  params: SketchCleanupParams;
  foreground: string;
  final: boolean;
  batch?: 'reset'|'continue';
}

let source: CleanupSource | undefined;
let pipeline = new SketchCleanupPipeline();
self.onmessage = ({data}: MessageEvent<CleanupJob>) => {
  try {
    if (data.source) {
      source = data.source;
      pipeline = new SketchCleanupPipeline(data.batch==='continue' ? pipeline.contours : []);
    }
    if (!source) throw new Error('Missing source');
    const output = pipeline.run(source,data.params,data.foreground);
    if(data.batch) {
      const rgba=output.outputFormat==='vector'?new Uint8Array():output.rgba;
      self.postMessage({id:data.id,result:{rgba,strokes:output.strokes,outputFormat:output.outputFormat}},{transfer:[rgba.buffer]});
      source=undefined;
      return;
    }
    // Keep cached buffers owned by the worker while parameters are being edited.
    const rgba = output.rgba.slice();
    // Editable vectors get a persistent layer mask. Apply feathering there only once.
    if (data.final && output.outputFormat === 'vector' && data.params.scope === 'selection' && source.mask) {
      for (let p = 0; p < source.mask.length; p++) {
        const a = source.mask[p];
        if (a && a < 255) for (let i = p*4; i < p*4+4; i++) rgba[i] = Math.min(255,Math.round(rgba[i]*255/a));
      }
    }
    const result = { ...output, rgba, strokes: data.final ? output.strokes : [] };
    self.postMessage({id:data.id,result},{transfer:[rgba.buffer]});
  } catch {
    self.postMessage({id:data.id,error:true});
  }
};
