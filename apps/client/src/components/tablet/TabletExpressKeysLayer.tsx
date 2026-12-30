import React, { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { subscribeNativeStylusAction, subscribeNativeStylusBarrel } from '../../engine/input/androidNativeBridge';
import { ShortcutManager } from '../../engine/ShortcutManager';
import {
  findExpressKeyBinding,
  getExpressKeySettings,
  rememberPenButton,
  signalFromStylusAction,
  HARDWARE_KEY_EVENT,
  isExpressKeyCaptureActive,
  setHeldPenAction,
  signalFromKeyboardEvent,
  syncExpressKeysToAndroid,
  useExpressKeySettings,
  type HardwareKeySignal,
} from '../../engine/input/tabletExpressKeys';
import { localizeShortcut } from '../../utils/shortcutLabels';
import { isShortcutActionEvent, pressShortcutAction, releaseShortcutAction, runShortcutAction } from '../workspace/QuickActions';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/**
 * Runtime listener for external pen display / tablet express keys & dials.
 * Receives native Android `lumina-hardware-key` events and desktop/web keyboard fallback,
 * dispatching mapped actions through the workspace keyboard handlers.
 */
export const TabletExpressKeysLayer: React.FC = () => {
  const { t } = useI18n();
  const settings = useExpressKeySettings();
  const heldBindingsRef = useRef(new Map<string, string>());
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    syncExpressKeysToAndroid();
  }, [settings]);

  useEffect(() => {
    const heldBindings = heldBindingsRef.current;
    const releaseBinding = (signalId: string) => {
      const actionId = heldBindings.get(signalId);
      if (!actionId) return;
      heldBindings.delete(signalId);
      setHeldPenAction(signalId);
      for (const heldAction of heldBindings.values()) {
        if (heldAction === actionId) return;
      }
      releaseShortcutAction(actionId);
    };
    const releaseAllBindings = () => {
      for (const signalId of heldBindings.keys()) releaseBinding(signalId);
    };

    const showFeedback = (label: string, actionId: string) => {
      const item = ShortcutManager.getInstance().getShortcuts().find((s) => s.id === actionId);
      const actionLabel = item ? localizeShortcut(item, t).label : actionId;
      setToast(`${label} → ${actionLabel}`);
      if (toastTimer.current) clearTimeout(toastTimer.current);
      toastTimer.current = setTimeout(() => setToast(null), 900);
    };

    const onHardwareKey = (event: Event) => {
      const detail = (event as CustomEvent<HardwareKeySignal>).detail;
      if (!detail?.id) return;
      if (detail.phase === 'up') {
        releaseBinding(detail.id);
        return;
      }
      if (isExpressKeyCaptureActive() || heldBindings.has(detail.id)) return;
      const binding = findExpressKeyBinding(getExpressKeySettings(), detail.id);
      if (!binding) return;
      if (detail.phase === 'down' && detail.kind === 'key') {
        heldBindings.set(detail.id, binding.actionId);
        setHeldPenAction(detail.id, binding.actionId);
        if (!pressShortcutAction(binding.actionId)) {
          releaseBinding(detail.id);
          return;
        }
      } else {
        runShortcutAction(binding.actionId);
      }
      showFeedback(binding.label, binding.actionId);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (isShortcutActionEvent(event) || isExpressKeyCaptureActive()) return;
      if (isEditableTarget(event.target)) return;
      const sig = signalFromKeyboardEvent(event);
      if (!sig) return;
      const binding = findExpressKeyBinding(getExpressKeySettings(), sig.id);
      if (!binding) return;
      event.preventDefault();
      event.stopPropagation();
      runShortcutAction(binding.actionId);
      showFeedback(binding.label, binding.actionId);
    };

    // The pen's own buttons join the tablet's side keys, also while the settings wait for a key
    const forgetPen = subscribeNativeStylusAction((ev) => {
      const sig = signalFromStylusAction(ev, t.expressKeys.penButtons);
      if (!sig) return;
      rememberPenButton(sig);
      window.dispatchEvent(new CustomEvent(HARDWARE_KEY_EVENT, { detail: sig }));
    });
    const forgetBarrel = subscribeNativeStylusBarrel(() => {}); // keeps the angle penTwist() reads

    window.addEventListener(HARDWARE_KEY_EVENT, onHardwareKey);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', releaseAllBindings);
    return () => {
      forgetPen();
      forgetBarrel();
      window.removeEventListener(HARDWARE_KEY_EVENT, onHardwareKey);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', releaseAllBindings);
      releaseAllBindings();
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, [t]);

  if (!toast) return null;
  return (
    <div
      data-express-key-toast
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-20 z-[72] flex justify-center"
    >
      <div className="rounded-full border border-white/15 bg-neutral-900/90 px-3.5 py-1.5 text-xs font-medium text-neutral-100 shadow-xl backdrop-blur-md">
        {toast}
      </div>
    </div>
  );
};
