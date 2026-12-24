import React from 'react';
import { Lock, X } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { updateValuePickerSettings } from '../valuePicker/valuePickerSettings';
import { useGrayLock } from './grayLock';

/** 鎖定灰度 on / off, with a warning when the colour in use leaves nothing to pick (`warn` false: said elsewhere) */
export const GrayLockToggle: React.FC<{ color: string; className?: string; warn?: boolean }> = ({ color, className = '', warn = true }) => {
  const { t } = useI18n();
  const v = t.valuePicker;
  const { on, edge } = useGrayLock(color);
  return (
    <span className={`flex items-center gap-2 text-[11px] text-neutral-300 ${className}`}>
      <label className="flex shrink-0 items-center gap-1.5" title={v.lockGrayHint}>
        <input type="checkbox" data-gray-lock checked={on} className="accent-indigo-400"
          onChange={(e) => updateValuePickerSettings({ lockGray: e.target.checked })} />
        {v.lockGray}
      </label>
      {warn && edge && <span role="status" data-gray-lock-edge className="text-amber-300">{v.lockGrayEdge}</span>}
    </span>
  );
};

/** Above the swatches while the lock is on: why a pick is not the swatch's own colour, and a way to turn it off */
export const GrayLockNote: React.FC<{ color: string }> = ({ color }) => {
  const { t } = useI18n();
  const v = t.valuePicker;
  const { on, edge } = useGrayLock(color);
  if (!on) return null;
  return (
    <div data-gray-lock-note className="flex items-center gap-1.5 rounded-md bg-neutral-800/70 pl-1.5 text-[11px] leading-snug">
      <Lock className={`h-3 w-3 shrink-0 ${edge ? 'text-amber-300' : 'text-indigo-300'}`} aria-hidden />
      <p role="status" className={`min-w-0 flex-1 py-1 ${edge ? 'text-amber-300' : 'text-neutral-300'}`}>{edge ? v.lockGrayEdge : v.lockGrayOn}</p>
      <button type="button" data-gray-lock-off title={v.lockGrayOff} aria-label={v.lockGrayOff}
        onClick={() => updateValuePickerSettings({ lockGray: false })} className="atelier-icon-btn h-7 w-7 shrink-0">
        <X className="h-3.5 w-3.5" aria-hidden />
      </button>
    </div>
  );
};
