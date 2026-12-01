import type { PluginContext, PluginManifestModern, PluginPointerEvent, PluginPointerPhase } from './pluginApi';
import type { PluginToolSessionHandle, PluginToolSessionOptions } from './pluginHost';
import type { PluginRpcHandler, PluginV2Result } from './pluginRpc';

/**
 * Lazy wrapper around `startPluginToolSessionInWorker` so `CanvasWorkspace`
 * does not statically pull the QuickJS runtime (`runPlugin-*.js`, ~847 kB)
 * until a user actually starts a stroke with a custom plugin tool.
 */
export function startPluginToolSessionInWorkerLazy(
  manifest: PluginManifestModern,
  toolId: string,
  context: PluginContext,
  handler: PluginRpcHandler,
  options?: PluginToolSessionOptions,
): PluginToolSessionHandle {
  let abortedReason: string | null = null;
  let disposed = false;
  let resolvedSession: PluginToolSessionHandle | null = null;

  const sessionPromise = import('./runPlugin').then(({ startPluginToolSessionInWorker }) => {
    if (disposed || abortedReason !== null) {
      throw new Error(abortedReason ?? 'Plugin tool session is closed.');
    }
    const session = startPluginToolSessionInWorker(manifest, toolId, context, handler, options);
    resolvedSession = session;
    return session;
  });

  // Prevent unhandled rejections if the stroke is cancelled before the chunk finishes loading.
  sessionPromise.catch(() => {});

  const dispatchEvent = async (
    phase: PluginPointerPhase,
    pointerEvent: PluginPointerEvent,
  ): Promise<PluginV2Result> => {
    if (disposed || abortedReason !== null) {
      throw new Error(abortedReason ?? 'Plugin tool session is closed.');
    }
    const session = await sessionPromise;
    if (disposed || abortedReason !== null) {
      throw new Error(abortedReason ?? 'Plugin tool session is closed.');
    }
    return session.dispatchEvent(phase, pointerEvent);
  };

  const abort = (reason?: string) => {
    if (abortedReason === null) {
      abortedReason = reason ?? 'Plugin tool aborted.';
    }
    if (resolvedSession) {
      resolvedSession.abort(reason);
    } else {
      void sessionPromise.then((s) => s.abort(reason)).catch(() => {});
    }
  };

  const dispose = () => {
    disposed = true;
    if (resolvedSession) {
      resolvedSession.dispose();
    } else {
      void sessionPromise.then((s) => s.dispose()).catch(() => {});
    }
  };

  return { dispatchEvent, abort, dispose };
}
