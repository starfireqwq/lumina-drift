import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Disc3, Keyboard, Radio, RotateCcw, Search, Trash2, Usb, X } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { ShortcutManager } from '../../engine/ShortcutManager';
import {
  HARDWARE_KEY_EVENT,
  removeExpressKeyBinding,
  resetExpressKeyBindings,
  saveExpressKeySettings,
  setExpressKeyCaptureActive,
  signalFromKeyboardEvent,
  signalFromWheelEvent,
  updateExpressKeyAction,
  upsertExpressKeyBinding,
  useExpressKeySettings,
  type HardwareKeySignal,
} from '../../engine/input/tabletExpressKeys';
import { localizeShortcut } from '../../utils/shortcutLabels';
import { AtelierSwitch } from '../AtelierSwitch';

interface ActionOption {
  id: string;
  label: string;
  combo: string;
  searchText: string;
}

interface SearchableActionPickerProps {
  value: string;
  options: ActionOption[];
  placeholder: string;
  unassignedLabel: string;
  emptyLabel: string;
  ariaLabel: string;
  bindingId: string;
  onChange: (actionId: string) => void;
}

const SearchableActionPicker: React.FC<SearchableActionPickerProps> = ({
  value,
  options,
  placeholder,
  unassignedLabel,
  emptyLabel,
  ariaLabel,
  bindingId,
  onChange,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selected = useMemo(
    () => options.find((opt) => opt.id === value) ?? null,
    [options, value],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    const terms = q.split(/\s+/).filter(Boolean);
    return options.filter((opt) => terms.every((term) => opt.searchText.includes(term)));
  }, [options, query]);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    const onOutsideClick = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', onOutsideClick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', onOutsideClick);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative w-full min-w-0">
      <button
        type="button"
        aria-label={ariaLabel}
        aria-expanded={open}
        data-express-key-action={bindingId}
        onClick={() => {
          setOpen((prev) => !prev);
          setQuery('');
        }}
        className="flex w-full items-center justify-between gap-2 rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1 text-left text-[11px] text-neutral-100 hover:border-neutral-600"
      >
        <span className={`truncate ${selected ? 'text-neutral-100' : 'text-neutral-400'}`}>
          {selected ? selected.label : unassignedLabel}
        </span>
        <span className="flex items-center gap-1 shrink-0">
          {selected?.combo && (
            <span className="rounded bg-neutral-800 px-1 py-0.5 font-mono text-[10px] text-neutral-400">
              {selected.combo}
            </span>
          )}
          <ChevronDown className={`h-3 w-3 text-neutral-400 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
        </span>
      </button>

      {open && (
        <div
          role="listbox"
          className="absolute left-0 right-0 z-40 mt-1 rounded-lg border border-neutral-700 bg-neutral-900 shadow-2xl overflow-hidden"
        >
          <div className="flex items-center gap-1.5 border-b border-neutral-800 px-2 py-1.5 bg-neutral-950/60">
            <Search className="h-3 w-3 shrink-0 text-neutral-400" aria-hidden />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  setOpen(false);
                  setQuery('');
                } else if (e.key === 'Enter' && filtered.length > 0) {
                  e.preventDefault();
                  onChange(filtered[0].id);
                  setOpen(false);
                  setQuery('');
                }
              }}
              placeholder={placeholder}
              data-express-key-search={bindingId}
              className="w-full min-w-0 bg-transparent text-[11px] text-neutral-100 placeholder:text-neutral-500 focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="rounded p-0.5 text-neutral-400 hover:text-neutral-200"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
          <div className="max-h-48 overflow-y-auto py-1">
            {!query.trim() && (
              <button
                type="button"
                onClick={() => {
                  onChange('');
                  setOpen(false);
                  setQuery('');
                }}
                className={`flex w-full items-center justify-between px-2.5 py-1.5 text-left text-[11px] hover:bg-neutral-800 ${
                  !value ? 'bg-indigo-500/15 text-indigo-200' : 'text-neutral-400'
                }`}
              >
                <span>{unassignedLabel}</span>
              </button>
            )}
            {filtered.length === 0 ? (
              <div className="px-2.5 py-2 text-[11px] text-neutral-500">{emptyLabel}</div>
            ) : (
              filtered.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    onChange(opt.id);
                    setOpen(false);
                    setQuery('');
                  }}
                  className={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11px] hover:bg-neutral-800 ${
                    opt.id === value ? 'bg-indigo-500/20 text-indigo-200' : 'text-neutral-200'
                  }`}
                >
                  <span className="truncate">{opt.label}</span>
                  {opt.combo && (
                    <span className="shrink-0 rounded bg-neutral-800/90 px-1 py-0.5 font-mono text-[10px] text-neutral-400">
                      {opt.combo}
                    </span>
                  )}
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};

/** Settings → Shortcuts: External Pen Display / Tablet Express Keys & Dials */
export const TabletExpressKeysSection: React.FC = () => {
  const { t } = useI18n();
  const ek = t.expressKeys;
  const settings = useExpressKeySettings();
  const [capturing, setCapturing] = useState(false);
  const [lastSignal, setLastSignal] = useState<HardwareKeySignal | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [usbDial, setUsbDial] = useState<{ connected: boolean; available: boolean; device: string; status: string } | null>(null);
  const captureTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const actions = useMemo<ActionOption[]>(
    () =>
      ShortcutManager.getInstance()
        .getShortcuts()
        .map((item) => {
          const localized = localizeShortcut(item, t);
          const combo = item.currentCombo || '';
          return {
            id: item.id,
            label: localized.label,
            combo,
            searchText: `${localized.label} ${localized.hint} ${combo} ${item.id}`.toLowerCase(),
          };
        }),
    [t],
  );

  const callUsbDial = (action: 'status' | 'connect' | 'disconnect') => {
    const mobile = typeof window !== 'undefined'
      ? (window as {
          atelierMobile?: {
            controlUsbDial?: (act: string) => Promise<{ connected?: boolean; available?: boolean; device?: string; status?: string }>;
          };
        }).atelierMobile
      : undefined;
    if (!mobile?.controlUsbDial) return;
    void mobile.controlUsbDial(action).then((res) => {
      if (!res || typeof res !== 'object') return;
      setUsbDial({
        connected: Boolean(res.connected),
        available: Boolean(res.available),
        device: typeof res.device === 'string' ? res.device : '',
        status: typeof res.status === 'string' ? res.status : '',
      });
      if (action === 'connect' && res.status === 'requesting') {
        setTimeout(() => callUsbDial('status'), 1500);
        setTimeout(() => callUsbDial('status'), 3500);
      }
    }).catch(() => {});
  };

  useEffect(() => {
    callUsbDial('status');
  }, []);

  const stopCapture = () => {
    setCapturing(false);
    setExpressKeyCaptureActive(false);
    if (captureTimeoutRef.current) {
      clearTimeout(captureTimeoutRef.current);
      captureTimeoutRef.current = undefined;
    }
  };

  const startCapture = () => {
    setCapturing(true);
    setExpressKeyCaptureActive(true);
    if (captureTimeoutRef.current) clearTimeout(captureTimeoutRef.current);
    captureTimeoutRef.current = setTimeout(() => {
      stopCapture();
    }, 15000);
  };

  useEffect(() => () => {
    setExpressKeyCaptureActive(false);
    if (captureTimeoutRef.current) clearTimeout(captureTimeoutRef.current);
  }, []);

  useEffect(() => {
    if (!capturing) return;

    const acceptSignal = (sig: HardwareKeySignal) => {
      setLastSignal(sig);
      setHighlightedId(sig.id);
      const existing = settings.bindings.find((b) => b.id === sig.id);
      upsertExpressKeyBinding({
        id: sig.id,
        label: sig.label,
        kind: sig.kind,
        actionId: existing?.actionId ?? '',
        ...(sig.deviceName ? { deviceName: sig.deviceName } : {}),
      });
      stopCapture();
    };

    const onHardwareKey = (event: Event) => {
      const detail = (event as CustomEvent<HardwareKeySignal>).detail;
      if (!detail?.id || detail.phase === 'up') return;
      acceptSignal(detail);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        stopCapture();
        return;
      }
      const sig = signalFromKeyboardEvent(event);
      if (!sig) return;
      event.preventDefault();
      event.stopPropagation();
      acceptSignal(sig);
    };

    const onWheel = (event: WheelEvent) => {
      const sig = signalFromWheelEvent(event);
      if (!sig) return;
      event.preventDefault();
      event.stopPropagation();
      acceptSignal(sig);
    };

    window.addEventListener(HARDWARE_KEY_EVENT, onHardwareKey);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('wheel', onWheel, { capture: true, passive: false });
    return () => {
      window.removeEventListener(HARDWARE_KEY_EVENT, onHardwareKey);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('wheel', onWheel, true);
    };
  }, [capturing, settings.bindings]);

  return (
    <section
      data-settings-section="tablet-express-keys"
      className="flex flex-col gap-2.5 rounded-xl border border-neutral-800 bg-neutral-900/60 p-3 text-xs"
      aria-label={ek.title}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h4 className="flex items-center gap-1.5 font-bold text-white">
            <Keyboard className="h-3.5 w-3.5 shrink-0 text-indigo-400" aria-hidden />
            {ek.title}
          </h4>
          <p className="mt-0.5 text-[11px] text-neutral-400">{ek.desc}</p>
        </div>
        <AtelierSwitch
          checked={settings.enabled}
          onChange={(on: boolean) => saveExpressKeySettings({ enabled: on })}
          label={ek.enabled}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-express-key-capture
          onClick={capturing ? stopCapture : startCapture}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[11px] font-medium transition-colors ${
            capturing
              ? 'border-indigo-400 bg-indigo-500/20 text-indigo-200 animate-pulse'
              : 'border-indigo-500/40 bg-indigo-500/15 text-indigo-300 hover:bg-indigo-500/25'
          }`}
        >
          <Radio className="h-3.5 w-3.5" aria-hidden />
          <span>{capturing ? ek.capturing : ek.captureButton}</span>
        </button>

        {capturing && (
          <button
            type="button"
            onClick={stopCapture}
            className="rounded-lg border border-neutral-700 bg-neutral-800 px-2.5 py-1.5 text-[11px] text-neutral-300 hover:bg-neutral-700"
          >
            {ek.cancelCapture}
          </button>
        )}

        {usbDial && (usbDial.available || usbDial.connected) && (
          <button
            type="button"
            data-express-key-usb-dial
            onClick={() => callUsbDial(usbDial.connected ? 'disconnect' : 'connect')}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
              usbDial.connected
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                : 'border-neutral-700 bg-neutral-800 text-neutral-200 hover:bg-neutral-700'
            }`}
          >
            <Usb className="h-3.5 w-3.5" aria-hidden />
            <span>
              {usbDial.connected ? ek.disconnectUsbDial : ek.connectUsbDial}
            </span>
          </button>
        )}

        {settings.bindings.length > 0 && (
          <button
            type="button"
            onClick={() => resetExpressKeyBindings()}
            className="ml-auto inline-flex items-center gap-1 rounded-lg border border-neutral-700 bg-neutral-800 px-2.5 py-1.5 text-[11px] text-neutral-300 hover:bg-neutral-700"
          >
            <RotateCcw className="h-3 w-3" aria-hidden />
            <span>{ek.reset}</span>
          </button>
        )}
      </div>

      {usbDial?.connected && (
        <p className="text-[11px] text-emerald-400">
          {ek.usbDialConnected.replace('{device}', usbDial.device || 'USB HID')}
        </p>
      )}

      {lastSignal && (
        <div
          data-express-key-last
          className="rounded-lg border border-neutral-800 bg-neutral-950/70 px-2.5 py-1.5 font-mono text-[10px] text-neutral-300 break-all"
        >
          <span className="text-indigo-300 font-semibold mr-1.5">{ek.lastDetected}:</span>
          <span>{lastSignal.label}</span>
          {lastSignal.deviceName && (
            <span className="text-neutral-500 ml-1.5">· {lastSignal.deviceName}</span>
          )}
        </div>
      )}

      {settings.bindings.length === 0 ? (
        <p className="text-[11px] text-neutral-500 py-1">{ek.emptyHint}</p>
      ) : (
        <div className="overflow-visible">
          <table className="w-full text-[11px]">
            <thead>
              <tr className="text-left text-neutral-400">
                <th className="py-1 pr-2 font-medium">{ek.colKey}</th>
                <th className="py-1 pr-2 font-medium">{ek.colAction}</th>
                <th className="py-1 w-8" />
              </tr>
            </thead>
            <tbody>
              {settings.bindings.map((binding) => (
                <tr
                  key={binding.id}
                  data-express-key-row={binding.id}
                  className={`border-t border-neutral-800/70 ${
                    highlightedId === binding.id ? 'bg-indigo-500/10' : ''
                  }`}
                >
                  <td className="py-1.5 pr-2 text-neutral-200 whitespace-nowrap align-top">
                    <span className="inline-flex items-center gap-1.5">
                      {binding.kind === 'dial' ? (
                        <Disc3 className="h-3 w-3 text-emerald-400 shrink-0" aria-hidden />
                      ) : (
                        <Keyboard className="h-3 w-3 text-indigo-400 shrink-0" aria-hidden />
                      )}
                      <span className="font-mono">{binding.label}</span>
                    </span>
                    {binding.deviceName && (
                      <div className="text-[10px] text-neutral-500 truncate max-w-36">{binding.deviceName}</div>
                    )}
                  </td>
                  <td className="py-1.5 pr-2 align-top">
                    <SearchableActionPicker
                      value={binding.actionId}
                      options={actions}
                      placeholder={ek.searchActionPlaceholder}
                      unassignedLabel={ek.unassigned}
                      emptyLabel={ek.noMatchingActions}
                      ariaLabel={`${binding.label} · ${ek.colAction}`}
                      bindingId={binding.id}
                      onChange={(actionId) => updateExpressKeyAction(binding.id, actionId)}
                    />
                  </td>
                  <td className="py-1.5 text-right align-top">
                    <button
                      type="button"
                      aria-label={ek.remove}
                      onClick={() => removeExpressKeyBinding(binding.id)}
                      className="rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
