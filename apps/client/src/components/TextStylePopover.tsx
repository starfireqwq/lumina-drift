import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BoxSelect, Ellipsis, Strikethrough, Underline } from 'lucide-react';
import { DEFAULT_TEXT_SHAPE_BOX, TEXT_SHAPE_KINDS, type LayerTextMeta, type TextBackgroundMeta, type TextGradientMeta, type TextPathKind, type TextPathMeta, type TextShapeBoxMeta, type TextShapeKind, type TextWarpMeta, type TextWarpStyle } from '@atelier/shared';
import { DEFAULT_TEXT_PATH, TEXT_PATH_MAX_SIDES, TEXT_PATH_MIN_SIDES, isClosedTextPath } from '../engine/textPath';
import { useI18n } from '../context/I18nContext';
import { useAnchoredPopover } from '../utils/popoverPosition';
import { OverlayPresence } from './OverlayPresence';
import { ColorPopoverButton } from './workspace/ToolOptionsBar';

export const textToolButton = 'flex h-7 min-w-7 shrink-0 items-center justify-center rounded px-1 hover:bg-neutral-800 aria-pressed:bg-indigo-600/80';

export function TextNumberField({ label, value, min, max, step = 1, compact, testId, onChange }: {
  label: string;
  value: number | null;
  min: number;
  max: number;
  step?: number;
  compact?: boolean;
  testId?: string;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <label className={`flex min-w-0 items-center gap-2 ${compact ? 'shrink-0' : 'justify-between'}`} title={label}>
      {!compact && <span className="min-w-0 break-words">{label}</span>}
      <input type="number" data-testid={testId} min={min} max={max} step={step} aria-label={label}
        value={draft ?? value ?? ''} placeholder={value === null ? '—' : undefined}
        onChange={(e) => {
          setDraft(e.currentTarget.value);
          const next = e.currentTarget.valueAsNumber;
          if (Number.isFinite(next)) onChange(Math.min(max, Math.max(min, next)));
        }}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          // Back to the number in use: what was typed may have been out of range
          setDraft(null);
          const field = e.currentTarget;
          requestAnimationFrame(() => field.select());
        }}
        onBlur={() => setDraft(null)}
        className={`atelier-field h-7 shrink-0 px-1 text-[11px] ${compact ? 'w-12' : 'w-16'}`} />
    </label>
  );
}

const DEFAULT_SHADOW = { color: '#000000', offsetX: 2, offsetY: 2, blur: 4, opacity: 0.5 };
const DEFAULT_BACKGROUND: TextBackgroundMeta = { color: '#ffffff', opacity: 0.85, padding: 8, radius: 6 };
const DEFAULT_WARP: TextWarpMeta = { style: 'arc', amount: 40 };
const WARP_STYLES: TextWarpStyle[] = ['none', 'arc', 'wave', 'flag'];
type TextShadow = NonNullable<LayerTextMeta['shadow']>;
type SubPanel = 'shadow' | 'background' | 'gradient' | 'warp' | 'path' | 'shape';
const PATH_KINDS: Array<TextPathKind | 'none'> = ['none', 'arc', 'circle', 'ellipse', 'polygon', 'wave', 'custom'];

function SubPopover({ open, label, anchor, panel, children }: {
  open: boolean; label: string; anchor: React.RefObject<HTMLButtonElement | null>; panel: SubPanel; children: React.ReactNode;
}) {
  const pos = useAnchoredPopover(open, anchor, null, { align: 'right', fallbackWidth: 224 });
  return (
    <OverlayPresence open={open} kind="popover">
      <div ref={pos.setPopoverEl} data-text-editor-popover data-text-editor-sub={panel} data-text-editor-shadow={panel === 'shadow' ? '' : undefined}
        role="dialog" aria-label={label} inert={!open}
        className="atelier-popover fixed z-[94] grid w-56 max-w-[calc(100dvw-16px)] gap-2 overflow-y-auto p-2 text-xs"
        style={{ left: pos.left, top: pos.top, maxHeight: pos.maxHeight }}>
        {children}
      </div>
    </OverlayPresence>
  );
}

export function TextStylePopover({ meta, onPatch, onToggleBox, onDrawPath, tracking, fitScale, overflows }: {
  meta: LayerTextMeta;
  /** How much smaller the text in a frame is drawn to stay inside it */
  fitScale?: number;
  overflows?: boolean;
  /** 選取字距: extra space after each selected character (needs a selection) */
  tracking?: { value: number; enabled: boolean; onChange: (value: number) => void };
  onPatch: (patch: Partial<LayerTextMeta>) => void;
  onToggleBox: () => void;
  /** Starts drawing a path on the canvas (the popover closes) */
  onDrawPath?: () => void;
}) {
  const { t: { textEditor: t, textPlus: tp } } = useI18n();
  const [moreOpen, setMoreOpen] = useState(false);
  const [sub, setSub] = useState<SubPanel | null>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const shadowButton = useRef<HTMLButtonElement>(null);
  const backgroundButton = useRef<HTMLButtonElement>(null);
  const gradientButton = useRef<HTMLButtonElement>(null);
  const warpButton = useRef<HTMLButtonElement>(null);
  const pathButton = useRef<HTMLButtonElement>(null);
  const shapeButton = useRef<HTMLButtonElement>(null);
  const morePos = useAnchoredPopover(moreOpen, moreButton, null, { align: 'right', fallbackWidth: 256 });
  const paintOrder = meta.paintOrder ?? 'stroke-behind';
  const shadow = meta.shadow ?? DEFAULT_SHADOW;
  const setShadow = (patch: Partial<TextShadow>) => onPatch({ shadow: { ...shadow, ...patch } });
  const background = meta.background ?? DEFAULT_BACKGROUND;
  const setBackground = (patch: Partial<TextBackgroundMeta>) => onPatch({ background: { ...background, ...patch } });
  const gradient: TextGradientMeta = meta.gradientFill ?? { from: meta.color, to: '#ffffff', angle: 90 };
  const setGradient = (patch: Partial<TextGradientMeta>) => onPatch({ gradientFill: { ...gradient, ...patch } });
  const warp = meta.warp ?? DEFAULT_WARP;
  const textPath: TextPathMeta = meta.path ?? DEFAULT_TEXT_PATH;
  const setPath = (patch: Partial<TextPathMeta>) => onPatch({ path: { ...textPath, ...patch } });
  const pathLabel = (kind: TextPathKind | 'none') => ({ none: tp.pathNone, arc: tp.pathArc, circle: tp.pathCircle, ellipse: tp.pathEllipse, polygon: tp.pathPolygon, wave: tp.pathWave, custom: tp.pathCustom })[kind];
  const closedPath = Boolean(meta.path && isClosedTextPath(meta.path.kind));
  const shapeBox: TextShapeBoxMeta = meta.shapeBox ?? DEFAULT_TEXT_SHAPE_BOX;
  const setShapeBox = (patch: Partial<TextShapeBoxMeta>) => {
    const nextBox = meta.box ?? { width: Math.max(260, Math.round(meta.fontSize * 9)), height: Math.max(180, Math.round(meta.fontSize * 6.5)) };
    onPatch({
      box: nextBox,
      path: null,
      shapeBox: { ...shapeBox, ...patch },
    });
  };
  const shapeLabel = (kind: TextShapeKind) => ({
    rect: tp.shapeRect,
    ellipse: tp.shapeEllipse,
    speech: tp.shapeSpeech,
    thought: tp.shapeThought,
    spiky: tp.shapeSpiky,
  })[kind];
  const outerWidth = meta.outerStrokeWidth ?? 0;
  const toggleSub = (panel: SubPanel) => setSub((open) => open === panel ? null : panel);
  const warpLabel = (style: TextWarpStyle) => ({ none: tp.warpNone, arc: tp.warpArc, wave: tp.warpWave, flag: tp.warpFlag })[style];
  const subButton = (panel: SubPanel, ref: React.RefObject<HTMLButtonElement | null>, label: string, active: boolean) => (
    <button ref={ref} type="button" data-testid={`text-editor-${panel}-toggle`} data-text-editor-sub={panel}
      data-text-editor-shadow={panel === 'shadow' ? '' : undefined} data-active={active || undefined}
      aria-expanded={sub === panel} aria-haspopup="dialog" onClick={() => toggleSub(panel)}
      className={`${textToolButton} min-w-0 break-words ${active ? 'text-cyan-300' : ''}`}>{label}</button>
  );

  const close = () => {
    setMoreOpen(false);
    setSub(null);
  };
  useEffect(() => {
    if (!moreOpen) return;
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || target.closest('[data-outline-color]')) return;
      if (!target.closest('[data-text-editor-popover]')) close();
      else if (!target.closest('[data-text-editor-sub]')) setSub(null);
    };
    window.addEventListener('pointerdown', outside, true);
    return () => window.removeEventListener('pointerdown', outside, true);
  }, [moreOpen]);

  return (
    <>
      <button ref={moreButton} type="button" data-testid="text-editor-more" data-text-editor-popover
        aria-label={t.more} title={t.more} aria-expanded={moreOpen} aria-haspopup="dialog"
        onClick={() => moreOpen ? close() : setMoreOpen(true)} className={textToolButton}><Ellipsis size={16} /></button>
      {createPortal(
        <>
          <OverlayPresence open={moreOpen} kind="popover">
            <div ref={morePos.setPopoverEl} data-text-editor-popover role="dialog" aria-label={t.more} inert={!moreOpen}
              className="atelier-popover fixed z-[93] grid w-64 max-w-[calc(100dvw-16px)] gap-2 overflow-y-auto p-2 text-xs"
              style={{ left: morePos.left, top: morePos.top, maxHeight: morePos.maxHeight }}>
              <TextNumberField label={t.letterSpacing} min={-200} max={1000} step={10} value={meta.letterSpacing ?? 0}
                testId="text-editor-letter-spacing" onChange={(letterSpacing) => onPatch({ letterSpacing })} />
              {tracking && (
                <div title={t.trackingHint} className={tracking.enabled ? '' : 'pointer-events-none opacity-45'} data-testid="text-editor-tracking-wrap">
                  <TextNumberField label={t.tracking} min={-1000} max={1000} step={10} value={tracking.value}
                    testId="text-editor-tracking" onChange={tracking.onChange} />
                </div>
              )}
              <div className="grid grid-cols-2 gap-2">
                <TextNumberField label={t.scaleX} min={10} max={1000} step={5} value={Math.round((meta.scaleX ?? 1) * 100)}
                  testId="text-editor-scale-x" onChange={(v) => onPatch({ scaleX: v === 100 ? undefined : v / 100 })} />
                <TextNumberField label={t.scaleY} min={10} max={1000} step={5} value={Math.round((meta.scaleY ?? 1) * 100)}
                  testId="text-editor-scale-y" onChange={(v) => onPatch({ scaleY: v === 100 ? undefined : v / 100 })} />
              </div>
              <TextNumberField label={t.lineHeight} min={0.8} max={3} step={0.1} value={meta.lineHeight}
                testId="text-editor-line-height" onChange={(lineHeight) => onPatch({ lineHeight })} />
              <TextNumberField label={t.strokeWidth} min={0} max={30} value={meta.strokeWidth}
                testId="text-editor-stroke-width" onChange={(strokeWidth) => onPatch({ strokeWidth })} />
              {meta.strokeWidth > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <ColorPopoverButton label={t.strokeColor} title={t.strokeColor} color={meta.strokeColor} data-testid="text-editor-stroke-color"
                    onChange={(strokeColor) => onPatch({ strokeColor })} />
                  <button type="button" data-testid="text-editor-paint-order" data-value={paintOrder}
                    className={textToolButton} onClick={() => onPatch({ paintOrder: paintOrder === 'stroke-front' ? 'stroke-behind' : 'stroke-front' })}>
                    {paintOrder === 'stroke-front' ? t.strokeFront : t.strokeBehind}
                  </button>
                </div>
              )}
              <TextNumberField label={tp.outerStroke} min={0} max={100} value={outerWidth}
                testId="text-editor-outer-stroke-width" onChange={(outerStrokeWidth) => onPatch({ outerStrokeWidth })} />
              {outerWidth > 0 && (
                <ColorPopoverButton label={tp.outerStrokeColor} title={tp.outerStrokeColor} color={meta.outerStrokeColor ?? '#000000'}
                  data-testid="text-editor-outer-stroke-color" onChange={(outerStrokeColor) => onPatch({ outerStrokeColor })} />
              )}
              <TextNumberField label={tp.rotation} min={-180} max={180} value={meta.rotationDeg ?? 0}
                testId="text-editor-rotation" onChange={(rotationDeg) => onPatch({ rotationDeg })} />
              <div className="flex flex-wrap items-center gap-1">
                <button type="button" data-testid="text-editor-underline" aria-pressed={Boolean(meta.underline)} aria-label={tp.underline} title={tp.underline}
                  onClick={() => onPatch({ underline: !meta.underline })} className={textToolButton}><Underline size={15} /></button>
                <button type="button" data-testid="text-editor-strikethrough" aria-pressed={Boolean(meta.strikethrough)} aria-label={tp.strikethrough} title={tp.strikethrough}
                  onClick={() => onPatch({ strikethrough: !meta.strikethrough })} className={textToolButton}><Strikethrough size={15} /></button>
              </div>
              <button type="button" data-testid="text-editor-box-toggle" aria-pressed={Boolean(meta.box)}
                onClick={onToggleBox} className={`${textToolButton} gap-1`}><BoxSelect size={14} />{t.wrapBox}</button>
              <div className="grid grid-cols-2 gap-1">
                {subButton('shadow', shadowButton, t.shadow, Boolean(meta.shadow))}
                {subButton('background', backgroundButton, tp.background, Boolean(meta.background))}
                {subButton('gradient', gradientButton, tp.gradient, Boolean(meta.gradientFill))}
                {subButton('warp', warpButton, tp.warp, Boolean(meta.warp && meta.warp.style !== 'none'))}
                {subButton('path', pathButton, tp.path, Boolean(meta.path))}
                {subButton('shape', shapeButton, tp.shapeFlow, Boolean(meta.shapeBox))}
              </div>
            </div>
          </OverlayPresence>
          <SubPopover open={moreOpen && sub === 'shadow'} label={t.shadow} anchor={shadowButton} panel="shadow">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={Boolean(meta.shadow)} onChange={(e) => onPatch({ shadow: e.target.checked ? shadow : null })} />
                {t.shadowEnabled}
              </label>
              {meta.shadow && <>
                <ColorPopoverButton label={t.shadowColor} title={t.shadowColor} color={shadow.color} onChange={(color) => setShadow({ color })} />
                <TextNumberField label={t.shadowX} min={-1000} max={1000} value={shadow.offsetX} onChange={(offsetX) => setShadow({ offsetX })} />
                <TextNumberField label={t.shadowY} min={-1000} max={1000} value={shadow.offsetY} onChange={(offsetY) => setShadow({ offsetY })} />
                <TextNumberField label={t.shadowBlur} min={0} max={200} value={shadow.blur} onChange={(blur) => setShadow({ blur })} />
                <TextNumberField label={t.shadowOpacity} min={0} max={100} value={Math.round(shadow.opacity * 100)} onChange={(opacity) => setShadow({ opacity: opacity / 100 })} />
              </>}
          </SubPopover>
          <SubPopover open={moreOpen && sub === 'background'} label={tp.background} anchor={backgroundButton} panel="background">
            <label className="flex items-center gap-2">
              <input type="checkbox" data-testid="text-editor-background-enabled" checked={Boolean(meta.background)}
                onChange={(e) => onPatch({ background: e.target.checked ? background : null })} />
              {tp.backgroundEnabled}
            </label>
            {meta.background && <>
              <ColorPopoverButton label={tp.backgroundColor} title={tp.backgroundColor} color={background.color}
                data-testid="text-editor-background-color" onChange={(color) => setBackground({ color })} />
              <TextNumberField label={tp.opacity} min={0} max={100} value={Math.round(background.opacity * 100)}
                testId="text-editor-background-opacity" onChange={(opacity) => setBackground({ opacity: opacity / 100 })} />
              <TextNumberField label={tp.padding} min={0} max={500} value={background.padding}
                testId="text-editor-background-padding" onChange={(padding) => setBackground({ padding })} />
              <TextNumberField label={tp.radius} min={0} max={500} value={background.radius}
                testId="text-editor-background-radius" onChange={(radius) => setBackground({ radius })} />
            </>}
          </SubPopover>
          <SubPopover open={moreOpen && sub === 'gradient'} label={tp.gradient} anchor={gradientButton} panel="gradient">
            <label className="flex items-center gap-2">
              <input type="checkbox" data-testid="text-editor-gradient-enabled" checked={Boolean(meta.gradientFill)}
                onChange={(e) => onPatch({ gradientFill: e.target.checked ? gradient : null })} />
              {tp.gradientEnabled}
            </label>
            {meta.gradientFill && <>
              <div className="flex flex-wrap items-center gap-2">
                <ColorPopoverButton label={tp.gradientFrom} title={tp.gradientFrom} color={gradient.from}
                  data-testid="text-editor-gradient-from" onChange={(from) => setGradient({ from })} />
                <ColorPopoverButton label={tp.gradientTo} title={tp.gradientTo} color={gradient.to}
                  data-testid="text-editor-gradient-to" onChange={(to) => setGradient({ to })} />
              </div>
              <TextNumberField label={tp.gradientAngle} min={-360} max={360} step={15} value={gradient.angle}
                testId="text-editor-gradient-angle" onChange={(angle) => setGradient({ angle })} />
            </>}
          </SubPopover>
          <SubPopover open={moreOpen && sub === 'warp'} label={tp.warp} anchor={warpButton} panel="warp">
            <div role="radiogroup" aria-label={tp.warp} className="grid grid-cols-2 gap-1">
              {WARP_STYLES.map((style) => {
                const checked = (meta.warp?.style ?? 'none') === style;
                return (
                  <button key={style} type="button" role="radio" aria-checked={checked} data-testid={`text-editor-warp-${style}`}
                    onClick={() => onPatch({ warp: style === 'none' ? null : { ...warp, style } })}
                    className={`${textToolButton} min-w-0 break-words ${checked ? 'bg-indigo-600/80' : ''}`}>{warpLabel(style)}</button>
                );
              })}
            </div>
            {meta.warp && meta.warp.style !== 'none' && (
              <TextNumberField label={tp.warpAmount} min={-100} max={100} step={5} value={warp.amount}
                testId="text-editor-warp-amount" onChange={(amount) => onPatch({ warp: { ...warp, amount } })} />
            )}
          </SubPopover>
          <SubPopover open={moreOpen && sub === 'path'} label={tp.path} anchor={pathButton} panel="path">
            {meta.vertical && <p className="text-[11px] text-amber-300">{tp.pathVerticalNote}</p>}
            <div role="radiogroup" aria-label={tp.path} className="grid grid-cols-2 gap-1">
              {PATH_KINDS.map((kind) => {
                const checked = (meta.path?.kind ?? 'none') === kind;
                return (
                  <button key={kind} type="button" role="radio" aria-checked={checked} data-testid={`text-editor-path-${kind}`}
                    onClick={() => {
                      if (kind === 'none') onPatch({ path: null });
                      else if (kind === 'custom' && !textPath.points) { close(); onDrawPath?.(); }
                      else setPath({ kind });
                    }}
                    className={`${textToolButton} min-w-0 break-words ${checked ? 'bg-indigo-600/80' : ''}`}>{pathLabel(kind)}</button>
                );
              })}
            </div>
            {onDrawPath && (
              <button type="button" data-testid="text-editor-path-draw" title={tp.pathDrawHint}
                onClick={() => { close(); onDrawPath(); }} className={`${textToolButton} gap-1`}>{tp.pathDraw}</button>
            )}
            {meta.path && <>
              {meta.path.kind !== 'custom' && !closedPath && (
                <TextNumberField label={tp.pathBend} min={-100} max={100} step={5} value={textPath.bend}
                  testId="text-editor-path-bend" onChange={(bend) => setPath({ bend })} />
              )}
              {closedPath && <>
                <label className="flex items-center gap-2 text-[11px] text-neutral-300">
                  <input type="checkbox" checked={textPath.bend < 0} data-testid="text-editor-path-inside"
                    onChange={(e) => setPath({ bend: e.target.checked ? -Math.abs(textPath.bend || 50) : Math.abs(textPath.bend || 50) })} />
                  {tp.pathInside}
                </label>
                <TextNumberField label={tp.pathRadius} min={0} max={20000} step={10} value={Math.round(textPath.radius ?? 0)}
                  testId="text-editor-path-radius" onChange={(radius) => setPath({ radius: radius > 0 ? radius : undefined })} />
                {meta.path.kind === 'ellipse' && (
                  <TextNumberField label={tp.pathAspect} min={20} max={500} step={5} value={Math.round((textPath.aspect ?? 0.6) * 100)}
                    testId="text-editor-path-aspect" onChange={(v) => setPath({ aspect: v / 100 })} />
                )}
                {meta.path.kind === 'polygon' && (
                  <TextNumberField label={tp.pathSides} min={TEXT_PATH_MIN_SIDES} max={TEXT_PATH_MAX_SIDES} step={1} value={textPath.sides ?? 6}
                    testId="text-editor-path-sides" onChange={(sides) => setPath({ sides })} />
                )}
              </>}
              <TextNumberField label={closedPath ? tp.pathStart : tp.pathOffset} min={-5000} max={5000} step={5} value={textPath.offset}
                testId="text-editor-path-offset" onChange={(offset) => setPath({ offset })} />
              <TextNumberField label={tp.pathShift} min={-500} max={500} step={1} value={textPath.shift}
                testId="text-editor-path-shift" onChange={(shift) => setPath({ shift })} />
            </>}
          </SubPopover>
          <SubPopover open={moreOpen && sub === 'shape'} label={tp.shapeFlow} anchor={shapeButton} panel="shape">
            <label className="flex items-center gap-2">
              <input type="checkbox" data-testid="text-editor-shape-enabled" checked={Boolean(meta.shapeBox)}
                onChange={(e) => {
                  if (e.target.checked) {
                    const nextBox = meta.box ?? { width: Math.max(280, Math.round(meta.fontSize * 9)), height: Math.max(200, Math.round(meta.fontSize * 6.5)) };
                    onPatch({
                      box: nextBox,
                      path: null,
                      align: meta.align ?? 'center',
                      shapeBox: { ...shapeBox },
                    });
                  } else {
                    onPatch({ shapeBox: null });
                  }
                }} />
              {tp.shapeFlowEnabled}
            </label>
            {meta.shapeBox && <>
              <div role="radiogroup" aria-label={tp.shapeFlow} className="grid grid-cols-2 gap-1">
                {TEXT_SHAPE_KINDS.map((kind) => {
                  const checked = shapeBox.shape === kind;
                  return (
                    <button key={kind} type="button" role="radio" aria-checked={checked} data-testid={`text-editor-shape-kind-${kind}`}
                      onClick={() => setShapeBox({ shape: kind })}
                      className={`${textToolButton} min-w-0 break-words ${checked ? 'bg-indigo-600/80 text-white' : ''}`}>{shapeLabel(kind)}</button>
                  );
                })}
              </div>
              <TextNumberField label={tp.shapePadding} min={0} max={200} step={2} value={Math.round(shapeBox.padding)}
                testId="text-editor-shape-padding" onChange={(padding) => setShapeBox({ padding })} />
              {(overflows || fitScale) && (
                <p role="status" data-testid="text-editor-shape-fit" className="text-[11px] text-amber-300">
                  {overflows ? tp.shapeOverflow : tp.shapeFitted.replace('{size}', String(Math.round(meta.fontSize * fitScale! * 10) / 10))}
                </p>
              )}
              <label className="flex items-center gap-2 text-[11px] text-neutral-300">
                <input type="checkbox" data-testid="text-editor-shape-outline" checked={shapeBox.showOutline !== false}
                  onChange={(e) => setShapeBox({ showOutline: e.target.checked })} />
                {tp.shapeShowOutline}
              </label>
              {shapeBox.showOutline !== false && <>
                <div className="flex flex-wrap items-center gap-2">
                  <ColorPopoverButton label={tp.shapeFillColor} title={tp.shapeFillColor} color={shapeBox.fillColor ?? '#ffffff'}
                    data-testid="text-editor-shape-fill" onChange={(fillColor) => setShapeBox({ fillColor })} />
                  <ColorPopoverButton label={tp.shapeStrokeColor} title={tp.shapeStrokeColor} color={shapeBox.strokeColor ?? '#111827'}
                    data-testid="text-editor-shape-stroke" onChange={(strokeColor) => setShapeBox({ strokeColor })} />
                </div>
                <TextNumberField label={tp.shapeStrokeWidth} min={0} max={40} step={0.5} value={shapeBox.strokeWidth ?? 2.5}
                  testId="text-editor-shape-stroke-width" onChange={(strokeWidth) => setShapeBox({ strokeWidth })} />
              </>}
            </>}
          </SubPopover>
        </>,
        document.body,
      )}
    </>
  );
}
