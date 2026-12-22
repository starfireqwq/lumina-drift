/** For painted 3D objects: how large the texture is, and looking at one part of the paint only */
import { useEffect, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import type { ChannelView } from '../../engine/reference3d/channelView3d';
import { SURFACE_SIZES, maxSurfaceSize, onSurfacePaintChange, surfacePaint3d, surfaceSize } from '../../engine/reference3d/surfacePaint3d';

const VIEWS: ChannelView[] = ['color', 'gloss', 'metal', 'rainbow', 'relief', 'glow', 'glass', 'foil'];
const field = 'atelier-field h-6 min-w-0 flex-1 px-1.5 text-[10px] [@media(pointer:coarse)]:h-9';

export function PaintTextureControls({ objId, view, onView }: { objId: string | null; view: ChannelView | null; onView: (view: ChannelView | null) => void }) {
  const mb = useI18n().t.materialBrush;
  const now = () => (objId && surfacePaint3d.sizeOf(objId)) || surfaceSize();
  const [size, setSize] = useState(now);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setSize(now());
    return onSurfacePaintChange(() => setSize(now()));
  }, [objId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const timer = objId ? setTimeout(() => surfacePaint3d.warm(objId), 300) : undefined;
    return () => clearTimeout(timer);
  }, [objId, size]);
  return (
    <div className="flex flex-wrap gap-x-2 gap-y-1 text-[10px]">
      <label className="flex min-w-[8.5rem] flex-1 items-center gap-1.5" title={mb.textureSizeHint}>
        <span className="shrink-0 text-neutral-400">{mb.textureSize}</span>
        <select data-testid="r3d-texture-size" className={field} value={size} disabled={busy} onChange={(e) => {
          setBusy(true);
          void surfacePaint3d.resize(objId, Number(e.target.value)).finally(() => { setBusy(false); setSize(now()); });
        }}>
          {SURFACE_SIZES.filter((s) => s <= maxSurfaceSize() || s === size).map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </label>
      <label className="flex min-w-[8.5rem] flex-1 items-center gap-1.5">
        <span className="shrink-0 text-neutral-400">{mb.viewPart}</span>
        <select data-testid="r3d-channel-view" className={field} value={view ?? ''} onChange={(e) => onView((e.target.value || null) as ChannelView | null)}>
          <option value="">{mb.viewAll}</option>
          {VIEWS.map((v) => <option key={v} value={v}>{v === 'foil' ? mb.viewFoil : mb.mapChannels[v]}</option>)}
        </select>
      </label>
    </div>
  );
}
