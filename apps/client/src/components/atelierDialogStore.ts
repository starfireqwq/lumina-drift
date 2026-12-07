import { dialogPopoutWindow } from './workspace/panelPopout';

export interface AtelierDialogOptions {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'default' | 'danger';
  /** Pass usePanelWindow() for an explicit target, or omit it to use the last active panel. */
  targetWindow?: (Window & typeof globalThis) | null;
}

export interface AtelierDialogRequest {
  id: number;
  kind: 'confirm' | 'alert';
  message: string;
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone: 'default' | 'danger';
  targetWindow: (Window & typeof globalThis) | null;
  resolve: (accepted: boolean) => void;
}

let nextId = 1;
const queue: AtelierDialogRequest[] = [];
const listeners = new Set<() => void>();

function resolveTargetWindow(target: AtelierDialogOptions['targetWindow']): AtelierDialogRequest['targetWindow'] {
  if (target === undefined) return dialogPopoutWindow();
  return target && typeof window !== 'undefined' && target !== window && !target.closed ? target : null;
}

function notifyListeners(): void {
  listeners.forEach((listener) => listener());
}

function enqueue(kind: AtelierDialogRequest['kind'], message: string, options?: AtelierDialogOptions): Promise<boolean> {
  return new Promise((resolve) => {
    queue.push({
      id: nextId++,
      kind,
      message,
      title: options?.title,
      confirmLabel: options?.confirmLabel,
      cancelLabel: options?.cancelLabel,
      tone: options?.tone ?? 'default',
      targetWindow: resolveTargetWindow(options?.targetWindow),
      resolve,
    });
    if (queue.length === 1) notifyListeners();
  });
}

export function atelierConfirm(message: string, options?: AtelierDialogOptions): Promise<boolean> {
  return enqueue('confirm', message, options);
}

export async function atelierAlert(message: string, options?: AtelierDialogOptions): Promise<void> {
  await enqueue('alert', message, options);
}

export function getActiveAtelierDialog(): AtelierDialogRequest | null {
  return queue[0] ?? null;
}

export function subscribeAtelierDialog(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function resolveActiveAtelierDialog(accepted: boolean): void {
  const active = queue.shift();
  if (!active) return;
  active.resolve(accepted);
  notifyListeners();
}

export function resetAtelierDialogsForTest(): void {
  for (const pending of queue.splice(0)) pending.resolve(false);
  notifyListeners();
}
