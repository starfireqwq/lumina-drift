import type { AtelierBrushPreset } from '@atelier/shared';
import type { BrushProperties } from '../engine/BrushRenderer';

type BrushPresetBase = Pick<AtelierBrushPreset, 'id' | 'name' | 'createdAt'> & Partial<AtelierBrushPreset>;

export function brushPresetFromProps(props: BrushProperties, base: BrushPresetBase): AtelierBrushPreset {
  const {
    color, customBrushUrl, customTextureUrl, dualTipUrl, secondaryColor: _secondary,
    pressureCurve, tipUrls, colorDynamics, ...settings
  } = props;

  return {
    ...base,
    version: base.version ?? '2.0',
    properties: {
      ...settings, color, pressureCurve, customTextureUrl, dualTipUrl,
      tipUrls: tipUrls ? [...tipUrls] : undefined,
      colorDynamics: colorDynamics ? { ...colorDynamics } : undefined,
    },
    tipDataUrl: customBrushUrl,
    tipUrls: tipUrls ? [...tipUrls] : undefined,
    textureDataUrl: customTextureUrl ?? null,
    dualTipDataUrl: dualTipUrl ?? null,
  };
}
