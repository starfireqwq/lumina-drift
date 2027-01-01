import { ADJUSTMENT_BLEND_MODE_IDS, type StrokeBlendMode } from '@atelier/shared';
import type { BrushProperties } from './BrushRenderer';

export const strokeBlendModes = Object.keys(ADJUSTMENT_BLEND_MODE_IDS).filter(mode => mode !== 'linear_dodge') as StrokeBlendMode[];
export const canBlendStroke = (props: Partial<BrushProperties>) =>
  !props.isEraser && !props.transparentErase && !props.markerMode &&
  !['tangent_normal', 'clone', 'filter'].includes(props.engineV3?.mode ?? '');

export function strokeBlendMode(props: Partial<BrushProperties>): StrokeBlendMode {
  const mode = props.strokeBlendMode;
  return mode && strokeBlendModes.includes(mode) && canBlendStroke(props) ? mode : 'normal';
}
