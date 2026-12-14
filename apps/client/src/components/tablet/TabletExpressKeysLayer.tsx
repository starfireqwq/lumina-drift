import React, { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { ShortcutManager } from '../../engine/ShortcutManager';
import {
  findExpressKeyBinding,
  HARDWARE_KEY_EVENT,
  isExpressKeyCaptureActive,
  signalFromKeyboardEvent,
  syncExpressKeysToAndroid,
  useExpressKeySettings,
  type HardwareKeySignal,
} from '../../engine/input/tabletExpressKeys';
import { localizeShortcut } from '../../utils/shortcutLabels';
import { runShortcutAction } from '../workspace/QuickActions';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/**
 * Runtime listener for external pen display / tablet express keys & dials.
 * Receives native Android `lumina-hardware-key` events and desktop/web keyboard fallback,
 * dispatching mapped actions through `runShortcutAction`.
 */
export const TabletExpressKeysLayer: React.FC = () => {
  const { t } = useI18n();
  const settings = useExpressKeySettings();
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    syncExpressKeysToAndroid();
  }, [settings]);

  useEffect(() => {
    const showFeedback = (label: string, actionId: string) => {
      const item = ShortcutManager.getInstance().getShortcuts().find((s) => s.id === actionId);
      const actionLabel = item ? localizeShortcut(item, t).label : actionId;
      setToast(`${label} → ${actionLabel}`);
      if (toastTimer.current) clearTimeout(toastTimer.current);
      toastTimer.current = setTimeout(() => setToast(null), 900);
    };

    const onHardwareKey = (event: Event) => {
      if (isExpressKeyCaptureActive()) return;
      const detail = (event as CustomEvent<HardwareKeySignal>).detail;
      if (!detail?.id) return;
      const binding = findExpressKeyBinding(settingsRef.current, detail.id);
      if (!binding) return;
      runShortcutAction(binding.actionId);
      showFeedback(binding.label, binding.actionId);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (isExpressKeyCaptureActive() || !settingsRef.current.enabled) return;
      if (isEditableTarget(event.target)) return;
      const sig = signalFromKeyboardEvent(event);
      if (!sig) return;
      const binding = findExpressKeyBinding(settingsRef.current, sig.id);
      if (!binding) return;
      event.preventDefault();
      event.stopPropagation();
      runShortcutAction(binding.actionId);
      showFeedback(binding.label, binding.actionId);
    };

    window.addEventListener(HARDWARE_KEY_EVENT, onHardwareKey);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener(HARDWARE_KEY_EVENT, onHardwareKey);
      window.removeEventListener('keydown', onKeyDown, true);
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
      <div className="rounded-full border border-white/15 bg-neutral-900/92 px-3.5 py-1.5 text-xs font-medium text-neutral-100 shadow-xl backdrop-blur-md">
        {toast}
      </div>
    </div>
  );
};
