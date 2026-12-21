import React, { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { ShortcutManager } from '../../engine/ShortcutManager';
import {
  GamepadInterpreter,
  RADIAL_DIRECTIONS,
  useGamepadSettings,
  type GamepadFrame,
  type RadialState,
} from '../../engine/input/gamepadMapping';
import {
  getLatestNativeGamepadSnapshot,
  subscribeNativeGamepad,
} from '../../engine/input/androidNativeBridge';
import { localizeShortcut } from '../../utils/shortcutLabels';
import { runShortcutAction } from '../workspace/QuickActions';

/** The first connected gamepad's buttons and axes (Android native bridge preferred when active), or null */
function readPad(): { buttons: boolean[]; axes: number[] } | null {
  const nativePad = getLatestNativeGamepadSnapshot();
  if (nativePad) {
    return { buttons: [...nativePad.buttons], axes: [...nativePad.axes] };
  }
  const pads = typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
  for (const pad of pads) {
    if (!pad || !pad.connected) continue;
    return {
      buttons: pad.buttons.map((b) => b.pressed || b.value > 0.5),
      axes: [...pad.axes],
    };
  }
  return null;
}

export function useActionLabel() {
  const { t } = useI18n();
  return (id: string | undefined) => {
    if (!id) return '';
    const item = ShortcutManager.getInstance().getShortcuts().find((s) => s.id === id);
    return item ? localizeShortcut(item, t).label : id;
  };
}

/**
 * 遊戲手把: polls the Gamepad API while a pad is connected and the setting is on, runs mapped
 * shortcut actions through the keyboard handler, and shows the stick menus / brush-size turn.
 */
export const GamepadLayer: React.FC = () => {
  const { t } = useI18n();
  const g = t.gamepad;
  const settings = useGamepadSettings();
  const label = useActionLabel();
  const interpreter = useRef(new GamepadInterpreter(settings));
  const [overlay, setOverlay] = useState<{ radial: RadialState[]; resizing: boolean }>({ radial: [], resizing: false });
  const overlayKey = useRef('');
  interpreter.current.setSettings(settings);

  useEffect(() => {
    if (!settings.enabled) return;
    const hasWebGamepad = typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function';
    let raf = 0;
    let running = false;
    const tick = () => {
      const snap = readPad();
      if (!snap) {
        running = false;
        interpreter.current.reset();
        setOverlay({ radial: [], resizing: false });
        overlayKey.current = '';
        return;
      }
      const frame: GamepadFrame = interpreter.current.update(snap);
      for (const id of frame.actions) runShortcutAction(id);
      const steps = Math.abs(frame.brushSteps);
      for (let i = 0; i < steps; i++) runShortcutAction(frame.brushSteps > 0 ? 'action_brush_larger' : 'action_brush_smaller');
      const key = JSON.stringify([frame.radial, frame.resizing]);
      if (key !== overlayKey.current) {
        overlayKey.current = key;
        setOverlay({ radial: frame.radial, resizing: frame.resizing });
      }
      raf = requestAnimationFrame(tick);
    };
    const start = () => {
      if (running) return;
      running = true;
      raf = requestAnimationFrame(tick);
    };
    if (hasWebGamepad) window.addEventListener('gamepadconnected', start);
    const unsubNative = subscribeNativeGamepad((snap) => {
      if (snap.connected) start();
    });
    if (readPad()) start();
    return () => {
      if (hasWebGamepad) window.removeEventListener('gamepadconnected', start);
      unsubNative();
      cancelAnimationFrame(raf);
      interpreter.current.reset();
    };
  }, [settings.enabled]);

  if (!settings.enabled || (!overlay.radial.length && !overlay.resizing)) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-24 z-[70] flex justify-center gap-4" data-gamepad-overlay aria-live="polite">
      {overlay.radial.map(({ stick, direction }) => {
        const cfg = settings.sticks[stick];
        return (
          <div key={stick} className="grid grid-cols-3 grid-rows-3 gap-1 rounded-2xl border border-white/10 bg-neutral-900/90 p-2 text-[11px] text-neutral-200 shadow-xl">
            {RADIAL_DIRECTIONS.map((dir) => {
              const pos = { up: 'col-start-2 row-start-1', right: 'col-start-3 row-start-2', down: 'col-start-2 row-start-3', left: 'col-start-1 row-start-2' }[dir];
              return (
                <span key={dir} data-gamepad-radial={dir} aria-current={direction === dir}
                  className={`${pos} min-w-16 rounded-lg px-2 py-1 text-center ${direction === dir ? 'bg-indigo-500 text-white' : 'bg-neutral-800'}`}>
                  {label(cfg.radial[dir]) || g.none}
                </span>
              );
            })}
            <span className="col-start-2 row-start-2 self-center text-center text-[10px] text-neutral-400">
              {stick === 'left' ? g.leftStick : g.rightStick}
            </span>
          </div>
        );
      })}
      {overlay.resizing && (
        <div className="self-end rounded-full border border-white/10 bg-neutral-900/90 px-3 py-1.5 text-xs text-neutral-100 shadow-xl">
          {g.overlayBrushSize}
        </div>
      )}
    </div>
  );
};
