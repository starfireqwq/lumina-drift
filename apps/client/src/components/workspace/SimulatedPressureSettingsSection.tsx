import { useSyncExternalStore } from 'react';
import { Hand, RotateCcw } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import {
  evaluateSimulatedPressureCurve, getMouseSimulatedPressure, getSimulatedPressureSettings, getTouchSimulatedPressure,
  resetSimulatedPressureSettings, setMouseSimulatedPressure, setTouchSimulatedPressure,
  subscribeMouseSimulatedPressure, subscribeSimulatedPressureSettings, subscribeTouchSimulatedPressure,
  updateSimulatedPressureSettings, type SimulatedPressureCurvePreset,
} from '../../engine/inputPreferences';
import { AtelierSwitch } from '../AtelierSwitch';

const presets: SimulatedPressureCurvePreset[] = ['natural', 'linear', 'soft', 'crisp', 's-curve'];
const sliders = [
  { field: 'intensity', min: 0, max: 100, step: 5, factor: 100 },
  { field: 'smoothing', min: 0, max: 100, step: 5, factor: 100 },
  { field: 'leadInLength', min: 0, max: 120, step: 2, factor: 1 },
  { field: 'leadOutLength', min: 0, max: 120, step: 2, factor: 1 },
  { field: 'minPressure', min: 5, max: 90, step: 1, factor: 100 },
  { field: 'maxPressure', min: 15, max: 100, step: 1, factor: 100 },
] as const;

export function SimulatedPressureSettingsSection() {
  const { t } = useI18n();
  const copy = t.simulatedPressure;
  const touch = useSyncExternalStore(subscribeTouchSimulatedPressure, getTouchSimulatedPressure, getTouchSimulatedPressure);
  const mouse = useSyncExternalStore(subscribeMouseSimulatedPressure, getMouseSimulatedPressure, getMouseSimulatedPressure);
  const settings = useSyncExternalStore(subscribeSimulatedPressureSettings, getSimulatedPressureSettings, getSimulatedPressureSettings);
  const curve = Array.from({ length: 33 }, (_, index) => {
    const speed = index / 32;
    const pressure = settings.maxPressure - (settings.maxPressure - settings.minPressure) * settings.intensity *
      evaluateSimulatedPressureCurve(speed, settings.curvePreset);
    return `${8 + 184 * speed},${68 - 60 * pressure}`;
  }).join(' ');

  return (
    <section aria-label={copy.title} className="flex min-w-0 flex-col gap-3 rounded-xl border border-neutral-800 p-3 text-xs">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-44 break-words">
          <h4 className="flex items-center gap-1.5 font-bold text-white">
            <Hand aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
            <span className="min-w-0 break-words">{copy.title}</span>
          </h4>
          <p className="mt-0.5 text-[11px] text-neutral-400">{copy.description} {copy.penUnaffected}</p>
        </div>
        <button type="button" data-setting="simulated-pressure-reset" onClick={resetSimulatedPressureSettings}
          className="flex min-w-0 max-w-full items-center gap-1 rounded-lg bg-neutral-800 px-2 py-1 text-[11px] text-neutral-300 hover:text-white">
          <RotateCcw aria-hidden="true" className="h-3 w-3 shrink-0" />
          <span className="min-w-0 break-words">{copy.reset}</span>
        </button>
      </div>

      {([
        ['touch-simulated-pressure', copy.touch, touch, setTouchSimulatedPressure],
        ['mouse-simulated-pressure', copy.mouse, mouse, setMouseSimulatedPressure],
      ] as const).map(([id, label, checked, setChecked]) => (
        <label key={id} className="flex min-w-0 cursor-pointer flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-lg bg-neutral-800/60 px-2 py-1.5">
          <span className="min-w-0 flex-1 break-words font-medium text-neutral-100">{label}</span>
          <AtelierSwitch dataSetting={id} label={label} checked={checked} onChange={setChecked} />
        </label>
      ))}

      {!touch && !mouse && <p className="min-w-0 break-words text-[11px] text-neutral-400">{copy.inactive}</p>}

      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="break-words font-medium text-neutral-100">{copy.curvePreset}</span>
          <div role="radiogroup" aria-label={copy.curvePreset} className="flex min-w-0 flex-wrap gap-1">
            {presets.map((preset, index) => (
              <button key={preset} type="button" role="radio" aria-checked={settings.curvePreset === preset}
                tabIndex={settings.curvePreset === preset ? 0 : -1} data-setting={`sim-pressure-curve-${preset}`}
                onClick={() => updateSimulatedPressureSettings({ curvePreset: preset })}
                onKeyDown={(event) => {
                  const delta = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
                  if (!delta) return;
                  event.preventDefault();
                  const next = presets[(index + delta + presets.length) % presets.length];
                  updateSimulatedPressureSettings({ curvePreset: next });
                  event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-setting="sim-pressure-curve-${next}"]`)?.focus();
                }}
                className={`min-w-0 break-words rounded-lg px-2 py-1 text-[11px] ${settings.curvePreset === preset ? 'bg-indigo-500/30 text-white ring-1 ring-indigo-400/70' : 'bg-neutral-800 text-neutral-300 hover:text-white'}`}>
                {copy.curves[preset]}
              </button>
            ))}
          </div>
        </div>
        <div className="min-w-0 rounded-lg bg-neutral-800/50 px-2 py-1 text-[10px] text-neutral-400">
          <div aria-hidden="true" className="break-words">{copy.pressureAxis}</div>
          <svg role="img" aria-label={`${copy.curvePreset} · ${copy.pressureAxis} / ${copy.speedAxis}`} viewBox="0 0 200 76"
            preserveAspectRatio="none" className="block h-16 w-full min-w-0">
            <path d="M8 8V68H192" fill="none" stroke="currentColor" strokeOpacity="0.6" vectorEffect="non-scaling-stroke" />
            <polyline points={curve} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" className="text-indigo-400" />
          </svg>
          <div aria-hidden="true" className="break-words text-right">{copy.speedAxis} →</div>
        </div>
        {sliders.map(({ field, min, max, step, factor }) => {
          const value = Math.round(settings[field] * factor);
          const unit = factor === 100 ? '%' : ' px';
          return (
            <label key={field} className="flex min-w-0 flex-col gap-1">
              <span className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                <span className="min-w-0 break-words font-medium text-neutral-100">{copy[field]}</span>
                <span aria-hidden="true" className="shrink-0 tabular-nums text-neutral-300">{value}{unit}</span>
              </span>
              <input type="range" min={min} max={max} step={step} value={value} aria-valuetext={`${value}${unit}`}
                data-setting={`sim-pressure-${field}`} className="w-full min-w-0 accent-indigo-500"
                onChange={(event) => updateSimulatedPressureSettings({ [field]: event.currentTarget.valueAsNumber / factor })} />
            </label>
          );
        })}
      </div>
    </section>
  );
}
