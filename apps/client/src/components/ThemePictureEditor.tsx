import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { resolveTheme } from '../theme/themes';
import {
  coloursFromPicture, coverView, dragPlacement, MAX_PICTURE_ZOOM, pictureEditor, softenPicture, workspacePicture, type PicturePlacement,
} from '../theme/workspacePicture';
import { AtelierModal, modalButton } from './AtelierModal';
import { OverlayPresence } from './OverlayPresence';

type Editing = NonNullable<ReturnType<typeof pictureEditor.get>>;

const Editor: React.FC<{ editing: Editing; onClose: () => void }> = ({ editing, onClose }) => {
  const { t, customTheme, setCustomTheme } = useI18n();
  const s = t.settings;
  const { source, isNew } = editing;
  const [at, setAt] = useState<PicturePlacement>(editing.placement);
  const colours = useMemo(() => {
    const small = document.createElement('canvas');
    small.width = small.height = 96;
    const ctx = small.getContext('2d')!;
    ctx.drawImage(source, 0, 0, 96, 96);
    return coloursFromPicture(ctx.getImageData(0, 0, 96, 96).data);
  }, [source]);
  /** null keeps the theme's colours */
  const [accent, setAccent] = useState<string | null>(isNew ? colours?.accent ?? null : null);
  const viewRef = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const soft = useMemo(() => softenPicture(source, at.blur), [source, at.blur]);
  const theme = accent && colours ? { ...customTheme, accent, tint: colours.tint } : customTheme;
  const aspect = typeof window === 'undefined' ? 16 / 9 : Math.max(0.5, Math.min(2.4, window.innerWidth / window.innerHeight));

  useEffect(() => {
    const view = viewRef.current!;
    const ctx = view.getContext('2d')!;
    const { vars } = resolveTheme('custom', theme);
    ctx.globalAlpha = 1;
    ctx.fillStyle = vars['--workspace-bg'];
    ctx.fillRect(0, 0, view.width, view.height);
    const { scale, left, top } = coverView(view.width, view.height, soft.width, soft.height, at);
    ctx.globalAlpha = 1 - at.fade;
    ctx.drawImage(soft, left, top, soft.width * scale, soft.height * scale);
    // A stand-in for the paper and a panel, to judge the result by
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#ffffff';
    const h = view.height * 0.6, w = Math.min(view.width * 0.42, h);
    ctx.fillRect((view.width - w) / 2, (view.height - h) / 2, w, h);
    ctx.fillStyle = `rgb(${vars['--n-900']})`;
    ctx.fillRect(view.width * 0.86, view.height * 0.08, view.width * 0.12, view.height * 0.84);
    ctx.fillStyle = `rgb(${vars['--a-500']})`;
    ctx.fillRect(view.width * 0.875, view.height * 0.14, view.width * 0.09, view.height * 0.06);
  });

  const move = (e: React.PointerEvent) => {
    const from = drag.current;
    if (!from || from.id !== e.pointerId) return;
    const view = viewRef.current!.getBoundingClientRect();
    const dx = e.clientX - from.x, dy = e.clientY - from.y;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
    setAt((now) => dragPlacement(now, dx, dy, view.width, view.height, source.width, source.height));
  };
  const apply = () => {
    void workspacePicture.save(source, at, isNew).catch((error) => console.warn('[theme] the background picture was not kept:', error));
    setCustomTheme(theme);
    onClose();
  };
  const slider = (label: string, value: number, min: number, max: number, set: (v: number) => void, id: string) => (
    <label className="grid grid-cols-[5.5rem_1fr_2.75rem] items-center gap-2 text-xs text-neutral-300">
      <span>{label}</span>
      <input type="range" min={min} max={max} value={Math.round(value * 100)} data-testid={`theme-picture-${id}`} onChange={(e) => set(Number(e.target.value) / 100)} className="w-full" />
      <span className="text-right font-mono tabular-nums text-neutral-400">{Math.round(value * 100)}%</span>
    </label>
  );
  return (
    <AtelierModal title={s.themePicture} icon={<ImageIcon className="h-4 w-4" />} width="lg" onClose={onClose}
      footer={<>
        <button type="button" className={modalButton.secondary} onClick={onClose}>{t.common.cancel}</button>
        <button type="button" className={modalButton.primary} onClick={apply} data-testid="theme-picture-apply">{t.common.apply}</button>
      </>}>
      <div className="flex flex-col gap-3">
        <canvas ref={viewRef} width={Math.round(Math.sqrt(230_000 * aspect))} height={Math.round(Math.sqrt(230_000 / aspect))}
          className="mx-auto max-h-[46dvh] max-w-full cursor-move rounded-lg border border-neutral-700" style={{ touchAction: 'none' }}
          aria-label={s.themePictureDrag} data-testid="theme-picture-view"
          onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY }; }}
          onPointerMove={move} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
          onWheel={(e) => setAt((now) => ({ ...now, zoom: Math.max(1, Math.min(MAX_PICTURE_ZOOM, now.zoom * (e.deltaY < 0 ? 1.06 : 1 / 1.06))) }))} />
        <p className="text-center text-[11px] text-neutral-400">{s.themePictureDrag}</p>
        {slider(s.themePictureZoom, at.zoom, 100, MAX_PICTURE_ZOOM * 100, (zoom) => setAt({ ...at, zoom }), 'zoom')}
        {slider(s.themePictureBlur, at.blur, 0, 100, (blur) => setAt({ ...at, blur }), 'blur')}
        {slider(s.themePictureFade, at.fade, 0, 90, (fade) => setAt({ ...at, fade }), 'fade')}
        {colours && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-300" role="radiogroup" aria-label={s.themePictureColours}>
            <span>{s.themePictureColours}</span>
            <button type="button" role="radio" aria-checked={!accent} onClick={() => setAccent(null)}
              className={`rounded-md border px-2 py-1 text-[11px] ${accent ? 'border-neutral-700 text-neutral-300' : 'border-indigo-500 text-white'}`}>{s.themePictureKeepColours}</button>
            {colours.choices.map((c) => (
              <button key={c} type="button" role="radio" aria-checked={accent === c} aria-label={c} onClick={() => setAccent(c)}
                className={`h-7 w-7 rounded-full border-2 ${accent === c ? 'border-white ring-2 ring-indigo-500' : 'border-neutral-700'}`} style={{ background: c }} />
            ))}
          </div>
        )}
      </div>
    </AtelierModal>
  );
};

/** One editor for the whole app: a theme menu closes itself when something outside it is clicked */
export const ThemePictureEditorHost: React.FC = () => {
  const editing = useSyncExternalStore(pictureEditor.subscribe, pictureEditor.get, pictureEditor.get);
  const last = useRef(editing);
  if (editing) last.current = editing;
  useEffect(() => { void workspacePicture.load(); }, []);
  return (
    <OverlayPresence open={Boolean(editing)}>
      {last.current && <Editor key={last.current.isNew ? 'new' : 'edit'} editing={last.current} onClose={() => pictureEditor.open(null)} />}
    </OverlayPresence>
  );
};
