import React, { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Copy, Diamond, Download, Repeat, Trash2 } from 'lucide-react';
import {
  closeFoilLoop, easeFoilKey, FOIL_MOTION_PRESETS, FOIL_MOTION_RATES, FOIL_MOTION_SECONDS, foilGifStep, foilMotionLoops, moveFoilKey, presetFoilMotion, removeFoilKey,
  retimeFoilMotion, setFoilKey, type FoilMotion, type FoilMotionPresetId, type LayerModel,
} from '@atelier/shared';
import { useI18n } from '../../context/I18nContext';
import { sanitizeFileNameSegment } from '../../engine/animationExport';
import {
  getFoilExportFormatAvailability, resolveDefaultFoilExportFormat, replaceReadyFoilExport, type ReadyFoilExport,
  exportFoilMotion, FOIL_EXPORT_FORMATS, foilExportSize, foilExportSizes, foilExportTooLong, FOIL_PICTURES_SECONDS, holdsTransparency, type FoilExportFormat, type FoilExportSize } from '../../engine/foilMotionExport';
import type { LayerManager } from '../../engine/LayerManager';
import { isSafariWebKit, getVideoExtensionFromBlob, unwrapMediaRecorderError } from '../../engine/videoExport';
import { canvasBusyLock } from '../../services/canvasBusyLock';
import { KeyframeCurveEditor } from '../KeyframeCurveEditor';
import { FoilMotionTimeline } from './FoilMotionTimeline';
import { foilOf } from './useFoilLayer';
import type { useFoilMotion } from './useFoilMotion';

const field = 'h-7 min-w-0 rounded-md border border-neutral-700 bg-neutral-900 px-1.5 text-[11px] text-neutral-100 outline-none focus:border-indigo-400 disabled:opacity-45';
const button = 'flex h-8 min-w-8 items-center justify-center gap-1 rounded-lg border border-neutral-700 bg-neutral-900/70 px-2 text-[11px] text-neutral-200 transition-colors hover:border-neutral-500 disabled:opacity-40';
const LABELS: Record<FoilExportFormat, string> = { mp4: 'MP4', webm: 'WebM', gif: 'GIF', apng: 'APNG' };
const CHOICE_KEY = 'atelier_foil_export';
const SIZE_NAMES: Record<FoilExportSize, string> = { '480p': '480p', '720p': '720p', '1080p': '1080p', '2k': '2K', '4k': '4K' };
/** One size for video and one for GIF and APNG */
type Choice = { format: FoilExportFormat; video: FoilExportSize; pictures: FoilExportSize };
const loadChoice = (): Choice => {
  const usual: Choice = { format: 'mp4', video: '1080p', pictures: '720p' };
  try {
    const { format, video, pictures } = JSON.parse(localStorage.getItem(CHOICE_KEY) || '{}');
    return {
      format: FOIL_EXPORT_FORMATS.includes(format) ? format : usual.format,
      video: foilExportSizes('mp4').includes(video) ? video : usual.video,
      pictures: foilExportSizes('gif').includes(pictures) ? pictures : usual.pictures,
    };
  } catch { return usual; }
};

/** 做成動畫: keys, curves and ready motions for the card of the tilt preview, and saving the result */
export const FoilMotionPanel: React.FC<{
  work: ReturnType<typeof useFoilMotion>;
  foils: readonly LayerModel[];
  selected: number | null;
  onSelect: (frame: number | null) => void;
  headRef: RefObject<HTMLDivElement | null>;
  clockRef: RefObject<HTMLSpanElement | null>;
  pose: () => { x: number; y: number };
  frame: () => number;
  onSeek: (frame: number) => void;
  onStop: () => void;
  layerManagerRef: RefObject<LayerManager | null>;
  canvasWidth: number;
  canvasHeight: number;
  title: string;
  /** The card and its hint */
  children: React.ReactNode;
  /** Room for the settings beside the card */
  wide: boolean;
  locked: boolean;
}> = ({ work, foils, selected, onSelect, headRef, clockRef, pose, frame, onSeek, onStop, layerManagerRef, canvasWidth, canvasHeight, title, children, wide, locked }) => {
  const { t } = useI18n();
  const c = t.layers.foilMotion;
  const { motion, change } = work;
  const [availability] = useState(() => getFoilExportFormatAvailability());
  const [choice, setChoice] = useState(() => {
    const saved = loadChoice();
    return { ...saved, format: resolveDefaultFoilExportFormat(saved.format, availability) };
  });
  const active = useRef<AbortController | null>(null);
  const readyRef = useRef<ReadyFoilExport | null>(null);
  const [readyExport, setReadyExport] = useState<ReadyFoilExport | null>(null);
  useEffect(() => () => {
    active.current?.abort();
    readyRef.current = replaceReadyFoilExport(readyRef.current, null);
  }, []);
  const shareFile = useMemo(() => {
    if (!readyExport || typeof navigator.share !== 'function') return null;
    try {
      const file = new File([readyExport.blob], readyExport.filename, { type: readyExport.mimeType });
      return navigator.canShare?.({ files: [file] }) ? file : null;
    } catch { return null; }
  }, [readyExport]);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [seconds, setSeconds] = useState<string | null>(null);
  const lights = foils.map((layer) => foilOf(layer)!), colour = useRef(motion.background ?? '#101014');
  if (motion.background) colour.current = motion.background;
  const key = motion.keys.find((k) => k.frame === selected) ?? null, isLast = key === motion.keys[motion.keys.length - 1];
  const say = (template: string, values: Record<string, string | number>) => Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), template);

  const limit = layerManagerRef.current?.foilViewLimit() ?? Infinity;
  const pictures = holdsTransparency(choice.format), chosen = pictures ? choice.pictures : choice.video, size = foilExportSize(canvasWidth, canvasHeight, chosen);
  const longest = Math.max(size.width, size.height), gifStep = choice.format === 'gif' ? foilGifStep(motion.fps) : 1;
  const tooLong = foilExportTooLong(choice.format, motion);
  const choose = (next: Partial<typeof choice>) => {
    const full = { ...choice, ...next };
    setChoice(full);
    try { localStorage.setItem(CHOICE_KEY, JSON.stringify(full)); } catch { /* only not remembered */ }
  };

  const addKey = () => {
    const at = frame();
    change((m) => setFoilKey(m, at, pose()));
    onSelect(at);
  };
  const move = (from: number, to: number, copy: boolean) => {
    const at = Math.max(0, Math.min(motion.length, to));
    change((m) => moveFoilKey(m, from, at, copy));
    onSelect(at);
    onSeek(at);
  };
  const remove = (at: number) => { change((m) => removeFoilKey(m, at)); onSelect(null); };
  const applySeconds = () => {
    const value = Number(seconds);
    setSeconds(null);
    if (seconds?.trim() && Number.isFinite(value)) change((m) => retimeFoilMotion(m, m.fps, value));
  };

  const save = async () => {
    const lm = layerManagerRef.current;
    if (!lm || busy || active.current) return;
    readyRef.current = replaceReadyFoilExport(readyRef.current, null);
    setReadyExport(null);
    onStop();
    setNote(null);
    setBusy(true);
    const stop = new AbortController();
    active.current = stop;
    try {
      const lock = canvasBusyLock.acquire({ reason: 'export-critical', messageKey: 'exportAnimation', progress: 0, timeoutMs: 600_000, onCancel: () => stop.abort() });
      let blob: Blob;
      try {
        blob = await exportFoilMotion({
          layerManager: lm, motion, format: choice.format, ...size, signal: stop.signal,
          onProgress: (done, total) => lock.update({ progress: Math.round((done / total) * 100), detail: `${done}/${total}` }),
        });
      } finally {
        lock.release();
      }
      const { ExportEngine, getDesktopExportFileBridge } = await import('../../engine/ExportEngine');
      if (stop.signal.aborted) return;
      const video = !holdsTransparency(choice.format), extension = choice.format === 'gif' ? 'gif' : choice.format === 'apng' ? 'png' : getVideoExtensionFromBlob(blob, choice.format as 'mp4' | 'webm');
      const name = `${sanitizeFileNameSegment(title) || 'lumina'}_foil.${extension}`;
      // On WebKit the original click has expired. Wait for a fresh gesture.
      const result = isSafariWebKit() && !getDesktopExportFileBridge()
        ? null
        : await ExportEngine.saveExportBlob(blob, name, { extension, filterName: extension === 'png' ? 'APNG' : extension.toUpperCase(), title: c.export });
      if (stop.signal.aborted) return;
      if (!result || result.fallbackDownload) {
        readyRef.current = replaceReadyFoilExport(readyRef.current, { blob, filename: name });
        setReadyExport(readyRef.current);
      } else if (!result.saved) setNote({ text: c.cancelled });
      else setNote({ text: `${say(c.saved, { name: result.filePath?.split(/[\\/]/).pop() || name })}${video && extension !== choice.format ? ` ${say(c.otherFormat, { format: extension.toUpperCase() })}` : ''}` });
    } catch (err) {
      if (stop.signal.aborted) setNote({ text: c.cancelled });
      else setNote({ text: say(c.failed, { reason: unwrapMediaRecorderError(err).message }), bad: true });
    } finally {
      active.current = null;
      setBusy(false);
    }
  };

  const share = async () => {
    if (!shareFile || !readyExport) return;
    try {
      await navigator.share({ files: [shareFile], title: readyExport.filename });
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError' && readyRef.current === readyExport) {
        setNote({ text: say(c.failed, { reason: unwrapMediaRecorderError(err).message }), bad: true });
      }
    }
  };

  const hints = [
    !availability.mp4.supported && availability.webm.supported && c.mp4UnsupportedHint,
    !availability.webm.supported && (availability.mp4.supported ? c.webmUnsupportedHint : c.videoUnsupportedHint),
    work.others && say(c.othersMotion, { name: work.others.ownerDisplayName || '?' }),
    !work.saved && foils.length > 0 && c.onlyHere,
    !motion.background && !holdsTransparency(choice.format) && say(c.noAlpha, { format: LABELS[choice.format] }),
    !motion.background && choice.format === 'gif' && c.gifAlpha,
    choice.format === 'gif' && c.gifLimits,
    gifStep > 1 && say(c.gifRate, { fps: motion.fps / gifStep }),
    choice.format === 'apng' && c.apngLimits,
    longest > Math.min(limit, Math.max(canvasWidth, canvasHeight)) && (limit < Math.max(canvasWidth, canvasHeight) ? say(c.sizeLimit, { size: limit }) : c.enlarged),
  ].filter((hint): hint is string => Boolean(hint));
  const toggle = (id: 'smooth' | 'shineOnly') => (
    <label className="flex min-h-7 cursor-pointer items-center gap-1.5 text-neutral-200" title={c[`${id}Hint`]}>
      <input type="checkbox" data-testid={`foil-motion-${id}`} checked={motion[id]} onChange={(e) => { const on = e.target.checked; change((m): FoilMotion => ({ ...m, [id]: on })); }} className="h-4 w-4 accent-indigo-500" /><span>{c[id]}</span>
    </label>
  );

  return (
    <div data-testid="foil-motion" className={wide ? 'grid grid-cols-[minmax(0,1fr)_15rem] items-start gap-3' : 'space-y-2'}>
      <div className={`space-y-2 ${wide ? '' : 'sticky -top-3 z-30 -mx-3 -mt-3 bg-neutral-900 px-3 pt-3 pb-1'}`}>
      {children}
      <FoilMotionTimeline motion={motion} headRef={headRef} selected={selected} disabled={locked} label={c.timeline} keyLabel={c.key} onSeek={onSeek} onSelect={onSelect} onMove={move} onRemove={remove} />
      <div className="flex items-center gap-1.5">
        <button type="button" data-testid="foil-motion-add" disabled={locked} title={c.addKeyHint} onClick={addKey} className={`${button} min-w-0 flex-1 border-amber-500/50 text-amber-100`}><Diamond className="h-3 w-3 shrink-0 fill-amber-400 text-amber-400" /><span className="truncate">{c.addKey}</span></button>
        <button type="button" data-testid="foil-motion-copy" disabled={locked || !key} title={c.copyKey} aria-label={c.copyKey} onClick={() => key && move(key.frame, frame() === key.frame ? Math.min(motion.length, key.frame + Math.max(1, Math.round(motion.fps / 4))) : frame(), true)} className={button}><Copy className="h-3.5 w-3.5" /></button>
        <button type="button" data-testid="foil-motion-delete" disabled={locked || !key} title={c.deleteKey} aria-label={c.deleteKey} onClick={() => key && remove(key.frame)} className={button}><Trash2 className="h-3.5 w-3.5" /></button>
        <span ref={clockRef} data-testid="foil-motion-clock" className="shrink-0 font-mono text-[10px] tabular-nums text-neutral-300" />
      </div>
      {key && !isLast && (
        <div data-testid="foil-motion-curve" className="flex flex-wrap items-center gap-1.5"><span className="text-neutral-300">{c.curve}</span>
          <KeyframeCurveEditor mode="compact" narrow testIdPrefix="foil-kf" easing={key.easing} bezier={key.bezier} disabled={locked} onChange={(ease) => change((m) => easeFoilKey(m, key.frame, ease), true)} /></div>
      )}
      </div>
      <div className="space-y-2">
      <select data-testid="foil-motion-preset" aria-label={c.preset} value="" disabled={locked} className={`${field} w-full`}
        onChange={(e) => { const id = e.target.value as FoilMotionPresetId; if (!id) return; change((m) => presetFoilMotion(id, m, lights)); onSelect(null); onSeek(0); }}>
        <option value="">{c.preset}</option>
        {FOIL_MOTION_PRESETS.map((id) => <option key={id} value={id}>{c.presets[id]}</option>)}
      </select>
      {motion.keys.length > 1 && !foilMotionLoops(motion, lights) && (
        <div className="flex items-center gap-1.5 text-amber-200"><span className="min-w-0 flex-1">{c.jump}</span>
          <button type="button" data-testid="foil-motion-close" disabled={locked} onClick={() => change(closeFoilLoop)} className={`${button} shrink-0`}><Repeat className="h-3.5 w-3.5" />{c.close}</button></div>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <label className="flex items-center gap-1.5 text-neutral-300">{c.length}
          <input data-testid="foil-motion-seconds" type="number" inputMode="decimal" title={say(c.lengthHint, { min: FOIL_MOTION_SECONDS.min, max: FOIL_MOTION_SECONDS.max })} step={0.5} min={FOIL_MOTION_SECONDS.min} max={FOIL_MOTION_SECONDS.max} disabled={locked} value={seconds ?? Number((motion.length / motion.fps).toFixed(2))}
            onChange={(e) => setSeconds(e.target.value)} onBlur={applySeconds} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} className={`${field} w-16 text-right`} />{c.seconds}</label>
        <label className="flex items-center gap-1.5 text-neutral-300">FPS
          <select data-testid="foil-motion-fps" value={motion.fps} disabled={locked} onChange={(e) => { const fps = Number(e.target.value); change((m) => retimeFoilMotion(m, fps, m.length / m.fps)); onSelect(null); }} className={field}>
            {FOIL_MOTION_RATES.map((fps) => <option key={fps} value={fps}>{fps}</option>)}</select></label>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">{toggle('smooth')}{toggle('shineOnly')}</div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-neutral-300">{c.background}</span>
        <input type="color" data-testid="foil-motion-colour" aria-label={c.background} disabled={locked || !motion.background} value={motion.background ?? colour.current} onChange={(e) => { const value = e.target.value; change((m) => ({ ...m, background: value }), true); }} className="h-7 w-10 cursor-pointer rounded border border-neutral-700 bg-neutral-900 p-0.5 disabled:opacity-40" />
        <label className="flex min-h-7 cursor-pointer items-center gap-1.5 text-neutral-200"><input type="checkbox" data-testid="foil-motion-clear" checked={!motion.background} disabled={locked} onChange={(e) => { const clear = e.target.checked; change((m) => ({ ...m, background: clear ? null : colour.current })); }} className="h-4 w-4 accent-indigo-500" />{c.transparent}</label>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 border-t border-neutral-800 pt-2">
        <select data-testid="foil-export-format" aria-label={c.format} title={c.format} value={choice.format} disabled={busy} onChange={(e) => choose({ format: e.target.value as FoilExportFormat })} className={`${field} h-8`}>
          {FOIL_EXPORT_FORMATS.map((id) => <option key={id} value={id} disabled={!availability[id].supported}>{LABELS[id]}{!availability[id].supported && (' · ' + c.formatUnsupported)}</option>)}</select>
        <select data-testid="foil-export-size" aria-label={c.size} title={c.size} value={chosen} disabled={busy} onChange={(e) => choose({ [pictures ? 'pictures' : 'video']: e.target.value as FoilExportSize })} className={`${field} h-8 flex-1`}>
          {foilExportSizes(choice.format).map((s) => { const { width, height } = foilExportSize(canvasWidth, canvasHeight, s); return <option key={s} value={s}>{SIZE_NAMES[s]} ({width} × {height})</option>; })}</select>
        <button type="button" data-testid="foil-export" disabled={busy || locked || tooLong || !motion.keys.length} title={!motion.keys.length ? c.noKeys : tooLong ? say(c.tooLong, { format: LABELS[choice.format], seconds: FOIL_PICTURES_SECONDS }) : c.export} onClick={() => void save()}
          className="flex h-8 min-w-full flex-1 items-center justify-center gap-1 rounded-lg bg-amber-500 px-3 text-[11px] font-semibold text-neutral-950 transition-colors hover:bg-amber-400 disabled:opacity-45"><Download className="h-3.5 w-3.5" />{c.export}</button>
      </div>
      {tooLong && <p role="alert" data-testid="foil-export-too-long" className="text-amber-200">{say(c.tooLong, { format: LABELS[choice.format], seconds: FOIL_PICTURES_SECONDS })}</p>}
      {hints.map((hint) => <p key={hint} className="text-[10px] text-neutral-300">{hint}</p>)}
      {readyExport && <div className="space-y-1 rounded-lg bg-neutral-800 p-2">
        <p role="status" className="break-all text-emerald-300">{c.readyTitle} · {readyExport.filename}</p>
        <p className="text-neutral-300">{c.safariDownloadHint}</p>
        <div className="flex flex-wrap gap-3">
          <a data-testid="foil-export-ready-download" className="py-2 text-amber-300 underline" href={readyExport.url} download={readyExport.filename} rel="noopener">{c.readyDownload}</a>
          {shareFile && <button type="button" data-testid="foil-export-ready-share" className="py-2 text-amber-300" onClick={() => void share()}>{c.readyShare}</button>}
        </div>
      </div>}
      {note && <p role="status" data-testid="foil-export-note" className={note.bad ? 'text-red-300' : 'text-emerald-300'}>{note.text}</p>}
      </div>
    </div>
  );
};
