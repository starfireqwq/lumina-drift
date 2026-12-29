import React, { useLayoutEffect, useRef, useState } from 'react';

type NumericOptions = {
  min?: number;
  max?: number;
  integer?: boolean;
  step?: number;
};

export function commitNumericDraft(draft: string, fallback: number, opts: NumericOptions): number {
  const text = draft.trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) return fallback;
  const parsed = Number(text);
  if (!Number.isFinite(parsed)) return fallback;
  // Step controls arrow increments only. Typed dimensions need not be multiples of it.
  const value = opts.integer ? Math.round(parsed) : parsed;
  return Math.max(opts.min ?? -Infinity, Math.min(opts.max ?? Infinity, value));
}

type Props = NumericOptions & Pick<React.InputHTMLAttributes<HTMLInputElement>,
  'id' | 'className' | 'aria-label' | 'title' | 'disabled' | 'placeholder'
> & {
  'data-testid'?: string;
  value: number;
  onCommit: (value: number) => void;
  onEnter?: (value: number) => void;
  onEditingChange?: (editing: boolean) => void;
  formatValue?: (value: number) => string;
  selectOnFocus?: boolean;
};

export function NumericDraftInput({
  value, onCommit, onEnter, onEditingChange, formatValue = String, selectOnFocus,
  integer, min, max, step = 1, ...attrs
}: Props) {
  // null follows the parent immediately, while '' is a valid focused draft.
  const [draft, setDraft] = useState<string | null>(null);
  const editing = draft !== null;
  const dirty = useRef(false);
  const opts = { integer, min, max, step };

  // Some windows listen for Escape in the capture phase, before the input.
  useLayoutEffect(() => {
    if (!editing || !onEditingChange) return;
    onEditingChange(true);
    return () => onEditingChange(false);
  }, [editing, onEditingChange]);

  function commit(next: number) {
    dirty.current = false;
    if (next !== value) onCommit(next);
  }

  return (
    <input
      {...attrs}
      type="text"
      inputMode={integer ? 'numeric' : 'decimal'}
      min={min}
      max={max}
      step={step}
      value={editing ? draft : formatValue(value)}
      onFocus={(e) => {
        setDraft(e.currentTarget.value);
        if (selectOnFocus) e.currentTarget.select();
      }}
      onChange={(e) => {
        dirty.current = true;
        setDraft(e.currentTarget.value);
      }}
      onBlur={(e) => {
        setDraft(null);
        if (dirty.current) commit(commitNumericDraft(e.currentTarget.value, value, opts));
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        const input = e.currentTarget;
        if (e.key === 'Escape') {
          e.preventDefault();
          dirty.current = false;
          input.blur();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          const next = dirty.current ? commitNumericDraft(input.value, value, opts) : value;
          commit(next);
          input.blur();
          onEnter?.(next);
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const base = dirty.current ? commitNumericDraft(input.value, value, opts) : value;
          const stepped = base + (e.key === 'ArrowUp' ? step : -step);
          const next = commitNumericDraft(String(Number(stepped.toFixed(12))), value, opts);
          setDraft(formatValue(next));
          commit(next);
        }
      }}
    />
  );
}
