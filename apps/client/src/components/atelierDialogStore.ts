import { dialogPopoutWindow } from './workspace/panelPopout';

export interface AtelierDialogOptions {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** A second way forward beside the main one (atelierChoose) */
  otherLabel?: string;
  tone?: 'default' | 'danger';
  /** Pass usePanelWindow() for an explicit target, or omit it to use the last active panel. */
  targetWindow?: (Window & typeof globalThis) | null;
}

/** false = cancelled, true = the main button, 'other' = the second one */
export type AtelierDialogAnswer = boolean | 'other';

export interface AtelierDialogRequest {
  id: number;
  kind: 'confirm' | 'alert';
  message: string;
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  otherLabel?: string;
  tone: 'default' | 'danger';
  targetWindow: (Window & typeof globalThis) | null;
  resolve: (answer: AtelierDialogAnswer) => void;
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

function enqueue(kind: AtelierDialogRequest['kind'], message: string, options?: AtelierDialogOptions): Promise<AtelierDialogAnswer> {
  return new Promise((resolve) => {
    queue.push({
      id: nextId++,
      kind,
      message,
      title: options?.title,
      confirmLabel: options?.confirmLabel,
      cancelLabel: options?.cancelLabel,
      otherLabel: options?.otherLabel,
      tone: options?.tone ?? 'default',
      targetWindow: resolveTargetWindow(options?.targetWindow),
      resolve,
    });
    if (queue.length === 1) notifyListeners();
  });
}

export async function atelierConfirm(message: string, options?: Omit<AtelierDialogOptions, 'otherLabel'>): Promise<boolean> {
  return await enqueue('confirm', message, options) === true;
}

/** Two ways forward and a way out; null = cancelled */
export async function atelierChoose(message: string, options: AtelierDialogOptions): Promise<'confirm' | 'other' | null> {
  const answer = await enqueue('confirm', message, options);
  return answer === true ? 'confirm' : answer || null;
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

export function resolveActiveAtelierDialog(accepted: AtelierDialogAnswer): void {
  const active = queue.shift();
  if (!active) return;
  active.resolve(accepted);
  notifyListeners();
}

export function resetAtelierDialogsForTest(): void {
  for (const pending of queue.splice(0)) pending.resolve(false);
  notifyListeners();
}
