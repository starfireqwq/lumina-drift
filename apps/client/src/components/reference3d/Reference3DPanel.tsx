/**
 * 3D 參考 panel: loads the 3D engine only when the panel is first shown.
 */
import { Suspense, lazy } from 'react';
import { useI18n } from '../../context/I18nContext';

const Reference3DEditor = lazy(() => import('./Reference3DEditor'));

interface Props {
  canvasWidth: number;
  canvasHeight: number;
  onRasterize: (picture: HTMLCanvasElement, name: string) => Promise<void> | void;
  onCreate3DLayer?: () => Promise<void> | void;
  onSplit3DLayers?: () => Promise<void> | void;
  active3DLayerName?: string | null;
  onOpenMaterials?: () => void;
  brushColor?: string;
  onPickBrushColor?: (hex: string) => void;
  /** The layer being painted, as a picture the size of the canvas */
  readActiveLayer?: () => HTMLCanvasElement | null;
}

export function Reference3DPanel(props: Props) {
  const { t } = useI18n();
  return (
    <Suspense fallback={<div className="p-3 text-[11px] text-neutral-400">{t.reference3d.loading}</div>}>
      <Reference3DEditor {...props} />
    </Suspense>
  );
}
