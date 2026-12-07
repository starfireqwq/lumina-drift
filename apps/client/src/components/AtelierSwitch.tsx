import React from 'react';

/**
 * On / off switch for the v1.6 Phase 4 settings (taper, paper texture, gamut mask, watermark).
 * The knob slides and, when it turns on, the streak of light runs under the switch once.
 */
export const AtelierSwitch: React.FC<{
  checked: boolean;
  label: string;
  onChange: (next: boolean) => void;
  testId?: string;
  dataSetting?: string;
  title?: string;
  /** Show the label next to the switch (otherwise it is only the accessible name) */
  showLabel?: boolean;
  disabled?: boolean;
}> = ({ checked, label, onChange, testId, dataSetting, title, showLabel = false, disabled = false }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    title={title ?? label}
    data-testid={testId}
    data-setting={dataSetting}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className="atelier-p4-switch inline-flex min-w-0 shrink-0 items-center gap-1.5 rounded-full px-0.5 py-0.5 text-[11px] text-neutral-200 disabled:opacity-50"
  >
    {showLabel && <span className="min-w-0 truncate">{label}</span>}
    <span aria-hidden="true" className={`relative h-4 w-7 shrink-0 rounded-full transition-colors duration-200 ${checked ? 'bg-indigo-500' : 'bg-neutral-600'}`}>
      <span className={`atelier-motion-transition absolute left-0.5 top-0.5 h-3 w-3 rounded-full bg-white shadow transition-transform duration-200 ${checked ? 'translate-x-3' : ''}`} />
    </span>
  </button>
);
