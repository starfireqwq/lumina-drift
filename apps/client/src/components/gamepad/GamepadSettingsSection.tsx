import React, { useEffect, useMemo, useState } from 'react';
import { Gamepad2, RotateCcw } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { ShortcutManager } from '../../engine/ShortcutManager';
import {
  GAMEPAD_BUTTONS,
  RADIAL_DIRECTIONS,
  STICK_MODES,
  resetGamepadMapping,
  saveGamepadSettings,
  useGamepadSettings,
  type ButtonMap,
  type GamepadButton,
  type StickId,
  type StickMode,
} from '../../engine/input/gamepadMapping';
import { localizeShortcut } from '../../utils/shortcutLabels';
import { AtelierSwitch } from '../AtelierSwitch';

function useConnectedPadName(): string | null {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return;
    const read = () => setName([...navigator.getGamepads()].find((p) => p?.connected)?.id ?? null);
    read();
    window.addEventListener('gamepadconnected', read);
    window.addEventListener('gamepaddisconnected', read);
    return () => {
      window.removeEventListener('gamepadconnected', read);
      window.removeEventListener('gamepaddisconnected', read);
    };
  }, []);
  return name;
}

const selectClass = 'w-full min-w-0 rounded-md border border-neutral-700 bg-neutral-900 px-1.5 py-1 text-[11px] text-neutral-100';

/** Settings → Shortcuts: 遊戲手把 mapping */
export const GamepadSettingsSection: React.FC = () => {
  const { t } = useI18n();
  const g = t.gamepad;
  const s = useGamepadSettings();
  const padName = useConnectedPadName();
  const supported = typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function';
  const actions = useMemo(
    () => ShortcutManager.getInstance().getShortcuts().map((item) => ({ id: item.id, label: localizeShortcut(item, t).label })),
    [t],
  );
  const options = (
    <>
      <option value="">{g.none}</option>
      {actions.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
    </>
  );
  const setButton = (layer: 'base' | 'shifted', button: GamepadButton, id: string) => {
    const next: ButtonMap = { ...s[layer] };
    if (id) next[button] = id; else delete next[button];
    saveGamepadSettings({ [layer]: next });
  };
  const setStick = (stick: StickId, patch: Partial<{ mode: StickMode; radial: Record<string, string> }>) => {
    saveGamepadSettings({ sticks: { ...s.sticks, [stick]: { ...s.sticks[stick], ...patch } } });
  };

  return (
    <section className="flex flex-col gap-2.5 rounded-xl border border-neutral-800 bg-neutral-900/60 p-3 text-xs" aria-label={g.title}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h4 className="flex items-center gap-1.5 font-bold text-white">
            <Gamepad2 className="h-3.5 w-3.5 shrink-0 text-indigo-400" aria-hidden />
            {g.title}
          </h4>
          <p className="mt-0.5 text-[11px] text-neutral-400">{g.desc}</p>
        </div>
        <AtelierSwitch checked={s.enabled} onChange={(on: boolean) => saveGamepadSettings({ enabled: on })} label={g.enabled} />
      </div>
      <p className="text-[11px] text-neutral-300" data-gamepad-status>
        {!supported ? g.unsupported : padName ? g.connected.replace('{name}', padName) : g.notConnected}
      </p>

      <label className="flex items-center justify-between gap-2 text-[11px]">
        <span className="text-neutral-300">{g.shiftButton}</span>
        <select value={s.shiftButton ?? ''} className={`${selectClass} max-w-40`} data-gamepad-shift
          onChange={(e) => saveGamepadSettings({ shiftButton: (e.target.value || null) as GamepadButton | null })}>
          <option value="">{g.none}</option>
          {GAMEPAD_BUTTONS.map((b) => <option key={b} value={b}>{g.buttons[b]}</option>)}
        </select>
      </label>

      <div className="overflow-x-auto">
        <table className="w-full text-[11px]">
          <thead>
            <tr className="text-left text-neutral-400">
              <th className="py-1 pr-2 font-medium">{g.button}</th>
              <th className="py-1 pr-2 font-medium">{g.layerBase}</th>
              <th className="py-1 font-medium">{g.layerShifted}</th>
            </tr>
          </thead>
          <tbody>
            {GAMEPAD_BUTTONS.map((b) => (
              <tr key={b} className="border-t border-neutral-800/70">
                <td className="py-1 pr-2 text-neutral-300">{g.buttons[b]}</td>
                {b === s.shiftButton ? (
                  <td colSpan={2} className="py-1 text-neutral-500">{g.shiftButton}</td>
                ) : (['base', 'shifted'] as const).map((layer) => (
                  <td key={layer} className="py-1 pr-2">
                    <select value={s[layer][b] ?? ''} aria-label={`${g.buttons[b]} · ${layer === 'base' ? g.layerBase : g.layerShifted}`}
                      data-gamepad-map={`${layer}-${b}`} className={selectClass} onChange={(e) => setButton(layer, b, e.target.value)}>
                      {options}
                    </select>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {(['left', 'right'] as const).map((stick) => {
        const cfg = s.sticks[stick];
        const stickName = stick === 'left' ? g.leftStick : g.rightStick;
        return (
          <div key={stick} className="flex flex-col gap-1.5 rounded-lg border border-neutral-800 p-2">
            <label className="flex items-center justify-between gap-2 text-[11px]">
              <span className="font-medium text-neutral-100">{g.stickMode.replace('{stick}', stickName)}</span>
              <select value={cfg.mode} className={`${selectClass} max-w-44`} data-gamepad-stick={stick}
                onChange={(e) => setStick(stick, { mode: e.target.value as StickMode })}>
                {STICK_MODES.map((m) => <option key={m} value={m}>{g.stickModes[m]}</option>)}
              </select>
            </label>
            {cfg.mode === 'radial' && (
              <>
                <p className="text-[10px] text-neutral-500">{g.radialHint}</p>
                <div className="grid grid-cols-2 gap-1.5">
                  {RADIAL_DIRECTIONS.map((dir) => (
                    <label key={dir} className="flex items-center gap-1.5 text-[11px]">
                      <span className="w-6 shrink-0 text-neutral-400">{g.directions[dir]}</span>
                      <select value={cfg.radial[dir] ?? ''} className={selectClass} aria-label={`${stickName} · ${g.directions[dir]}`}
                        onChange={(e) => {
                          const radial: Record<string, string> = { ...cfg.radial };
                          if (e.target.value) radial[dir] = e.target.value; else delete radial[dir];
                          setStick(stick, { radial });
                        }}>
                        {options}
                      </select>
                    </label>
                  ))}
                </div>
              </>
            )}
            {cfg.mode === 'brushSize' && <p className="text-[10px] text-neutral-500">{g.brushSizeHint}</p>}
          </div>
        );
      })}

      <button type="button" onClick={() => resetGamepadMapping()} data-gamepad-reset
        className="flex items-center gap-1 self-start rounded-md border border-neutral-700 px-2 py-1 text-[11px] hover:bg-neutral-800">
        <RotateCcw className="h-3 w-3" aria-hidden />
        {g.reset}
      </button>
    </section>
  );
};
