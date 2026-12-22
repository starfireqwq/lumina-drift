import type { GlProgram, Renderer, WebGLRenderer } from 'pixi.js';
import { adjustmentPrograms } from './adjustmentFilter';
import { layerEffectsPrograms } from './layerEffectsFilter';
import { filterMaskPrograms } from './layerManager/filterMaskFilters';

/** Only the part of Pixi's shader system used here: builds a program once and keeps it */
type ProgramStore = { _getProgramData?: (program: GlProgram) => unknown; _programDataHash?: Record<string, unknown> };

/**
 * Builds the large shaders ahead of their first use. Building one the usual way holds up the whole
 * window (about a second for adjustment layers); here the graphics driver works in the background
 * and Pixi then only picks up the finished result. Stops when `cancelled` says so.
 */
export async function warmUpShaders(renderer: Renderer, cancelled: () => boolean): Promise<void> {
  const gl = (renderer as WebGLRenderer).gl as WebGL2RenderingContext | undefined;
  const store = (renderer as WebGLRenderer).shader as unknown as ProgramStore | undefined;
  const parallel = gl?.getExtension?.('KHR_parallel_shader_compile') as { COMPLETION_STATUS_KHR: number } | null;
  if (!gl || !parallel || typeof store?._getProgramData !== 'function') return;
  const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
  const stop = () => cancelled() || gl.isContextLost();
  for (const program of [...adjustmentPrograms(), ...layerEffectsPrograms(), ...filterMaskPrograms()]) {
    if (stop()) return;
    if (store._programDataHash?.[(program as unknown as { _key: string })._key]) continue;
    const built = gl.createProgram();
    const shaders = ([[gl.VERTEX_SHADER, program.vertex], [gl.FRAGMENT_SHADER, program.fragment]] as const).map(([type, source]) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source!);
      gl.compileShader(shader);
      gl.attachShader(built, shader);
      return shader;
    });
    gl.linkProgram(built);
    // Asking for anything else before it is done would wait for it
    for (let i = 0; i < 200 && !stop() && !gl.getProgramParameter(built, parallel.COMPLETION_STATUS_KHR); i++) await wait(50);
    if (stop()) return;
    store._getProgramData(program);
    for (const shader of shaders) gl.deleteShader(shader);
    gl.deleteProgram(built);
    await wait(50);
  }
}
