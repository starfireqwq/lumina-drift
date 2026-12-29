import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, X } from 'lucide-react';
import { OverlayPresence } from '../OverlayPresence';
import { getColorDropController } from './ColorDropController';
import { useToolPopoverMode } from './touchCanvasPrefs';
import { useLongPressPopoverHandler } from './useToolPopoverPress';
import {
  isToolPopoverPanelTarget, placeAnchoredPopover, resolveToolButtonClick, resolveToolButtonLongPress,
  type ToolPopoverTabId, type ToolPopoverTarget,
} from './toolPopoverLogic';

export interface ToolPopoverTriggers {
  activePopoverTarget?: ToolPopoverTarget | null;
  onOpenToolPopover?: (target: ToolPopoverTarget, anchor: HTMLElement) => void;
  onCloseToolPopover?: () => void;
  longPressDelayMs?: number;
}

export function popoverTargetForButton(id: string): ToolPopoverTarget | undefined {
  switch (id) {
    case 'mixPad': return 'color';
    case 'vector': return 'vector_pen';
    case 'paint': case 'pencil': return 'brush';
    case 'select': return 'lasso';
    case 'object': case 'object_select': return 'object_select';
    case 'blend': return 'smudge';
    case 'fill': return 'bucket';
    case 'brush': case 'eraser': case 'smudge': case 'bucket': case 'eyedropper': case 'lasso':
    case 'transform': case 'vector_pen': case 'shape': case 'text': case 'ruler': case 'liquify':
    case 'hand': case 'layers': case 'color': case 'brushes': case 'reference3d': case 'toolPicker':
      return id;
  }
}

export function useToolPopoverButtons({
  activePopoverTarget, onOpenToolPopover, onCloseToolPopover, longPressDelayMs,
}: ToolPopoverTriggers, onPickBrush?: (anchor: HTMLElement) => void) {
  const popoverMode = useToolPopoverMode();
  const { bindButton } = useLongPressPopoverHandler();

  function bindPopover(target: ToolPopoverTarget | undefined, isToolActive: boolean, fallback: () => void,
    onPointerDownExtra?: (event: ReactPointerEvent<HTMLButtonElement>) => void, selectOnHold?: () => void) {
    if (!target) return { onClick: fallback };
    const kind = !selectOnHold && isToolPopoverPanelTarget(target) ? 'panel' : 'tool';
    const open = onOpenToolPopover
      ? (anchor: HTMLElement) => onOpenToolPopover(target, anchor)
      : target === 'brush' ? onPickBrush : undefined;
    const enabled = !!open && resolveToolButtonLongPress({ mode: popoverMode, kind }) === 'open-popover';
    return bindButton({
      enabled, delayMs: longPressDelayMs, onPointerDownExtra,
      onLongPress(anchor) {
        // Once a hold opens the wheel, moving before release must not commit a fill.
        if (target === 'color' && onPointerDownExtra) getColorDropController()?.cancel();
        if (kind === 'tool') (selectOnHold ?? fallback)();
        open?.(anchor);
      },
      onClick(anchor) {
        const decision = resolveToolButtonClick({ mode: popoverMode, kind, isToolActive,
          isPopoverOpenForThis: activePopoverTarget === target && (!selectOnHold || isToolActive) });
        if (decision === 'close-popover') onCloseToolPopover?.();
        else if (decision === 'open-popover' && open) open(anchor);
        else fallback();
      },
    });
  }

  const hint = (target: ToolPopoverTarget | undefined, category = false) => popoverMode !== 'off' && target &&
    (category || !isToolPopoverPanelTarget(target)) && (onOpenToolPopover || (target === 'brush' && onPickBrush))
      ? <span aria-hidden className="pointer-events-none absolute bottom-1 right-1 border-b-[5px] border-l-[5px] border-b-current border-l-transparent" />
      : null;
  return { bindPopover, hint };
}

export interface AnchoredToolPopoverProps {
  anchor: HTMLElement | null;
  target: ToolPopoverTarget | null;
  tabs: readonly { id: ToolPopoverTabId; label: string; icon: ReactNode; render: () => ReactNode }[];
  initialTab?: ToolPopoverTabId;
  title: string;
  expandLabel?: string;
  closeLabel: string;
  onExpand?: (activeTab: ToolPopoverTabId) => void;
  onClose: () => void;
}

type OpenProps = AnchoredToolPopoverProps & { anchor: HTMLElement; target: ToolPopoverTarget };

export function AnchoredToolPopover(props: AnchoredToolPopoverProps) {
  const { anchor, target } = props;
  const last = useRef<OpenProps | null>(null);
  const current = anchor && target ? { ...props, anchor, target } : null;
  useLayoutEffect(() => {
    if (current) last.current = current;
  }, [current]);
  const visible = current ?? last.current;
  return createPortal(
    <OverlayPresence open={Boolean(anchor && target)} kind="popover">
      {visible && <PopoverWindow {...visible} open={Boolean(current)} />}
    </OverlayPresence>, document.body);
}

function measure(anchor: HTMLElement, target: ToolPopoverTarget) {
  const vh = window.innerHeight;
  const preferredWidth = target === 'layers' || target === 'color' ? 392
    : target === 'brush' || target === 'brushes' ? 384 : 360;
  let minTop: number | undefined;
  const topBar = document.querySelector<HTMLElement>('[data-testid="touch-mode-top-bar"], [data-testid="simple-mode-top-bar"]');
  if (topBar && !topBar.contains(anchor)) {
    const barRect = topBar.getBoundingClientRect();
    if (barRect.height > 0 && barRect.bottom < vh * 0.35) minTop = Math.ceil(barRect.bottom) + 8;
  }
  return placeAnchoredPopover(anchor.getBoundingClientRect(), window.innerWidth, vh, {
    preferredWidth, preferredHeight: Math.min(520, Math.round(vh * 0.68)), minTop,
  });
}

function PopoverWindow({ anchor, target, tabs, initialTab, title, expandLabel, closeLabel,
  onExpand, onClose, open }: OpenProps & { open: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState(() => measure(anchor, target));
  const [selected, setSelected] = useState(initialTab);
  const active = tabs.find(tab => tab.id === selected) ?? tabs[0];

  useLayoutEffect(() => {
    if (!open) return;
    setSelected(initialTab);
    const place = () => setBox(measure(anchor, target));
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [anchor, target, initialTab, open]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const node = event.target;
      if (!(node instanceof Node) || root.current?.contains(node) || anchor.contains(node)) return;
      if (node instanceof Element && node.closest('[role="menu"], [role="listbox"], [data-popover-portal]')) return;
      onClose();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', escape, true);
    };
  }, [anchor, open, onClose]);

  if (!active) return null;
  const brushes = active.id === 'brushes';
  const fixedHeight = brushes || active.id === 'layers' || active.id === 'reference3d';
  const { left, top, width, height, above } = box;
  const boxStyle = fixedHeight
    ? { left, top, width, height }
    : above
      ? { left, bottom: Math.max(8, window.innerHeight - (top + height)), width, maxHeight: height }
      : { left, top, width, maxHeight: height };
  return (
    <div ref={root} role="dialog" aria-label={title} data-testid="anchored-tool-popover"
      data-popover-target={target} data-popover-tab={active.id}
      onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}
      style={boxStyle}
      className="atelier-popover pointer-events-auto fixed z-[70] flex flex-col overflow-hidden !rounded-2xl text-xs text-neutral-100 shadow-2xl">
      <div className="flex shrink-0 items-center gap-1 border-b border-neutral-700/60 p-1">
        <div role="tablist" aria-label={title} className="no-scrollbar flex min-w-0 flex-1 gap-1 overflow-x-auto overscroll-contain p-0.5">
          {tabs.map(tab => (
            <button key={tab.id} type="button" role="tab" aria-selected={active.id === tab.id}
              data-popover-tab-btn={tab.id} onClick={() => setSelected(tab.id)}
              className="flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 aria-selected:bg-indigo-500/30 aria-selected:text-indigo-100 aria-selected:ring-1 aria-selected:ring-indigo-400/70 text-neutral-300 hover:bg-white/10 hover:text-white transition-colors">
              {tab.icon}{tab.label}
            </button>
          ))}
        </div>
        {onExpand && <button type="button" data-testid="anchored-popover-expand" title={expandLabel}
          aria-label={expandLabel ?? title} className="atelier-icon-btn h-9 w-9 shrink-0"
          onClick={() => onExpand(active.id)}><Maximize2 size={16} /></button>}
        <button type="button" data-testid="anchored-popover-close" aria-label={closeLabel} title={closeLabel}
          className="atelier-icon-btn h-9 w-9 shrink-0" onClick={onClose}><X size={18} /></button>
      </div>
      <div key={active.id} role="tabpanel" aria-label={active.label} data-testid={brushes ? 'brush-picker' : undefined}
        className={brushes ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : 'min-h-0 flex-1 overflow-y-auto overscroll-contain'}>
        {active.render()}
      </div>
    </div>
  );
}
