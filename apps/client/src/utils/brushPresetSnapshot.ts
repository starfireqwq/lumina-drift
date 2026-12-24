import { DEFAULT_COMMUNITY_PRESETS, MIN_BRUSH_SPACING, type AtelierBrushPreset } from '@atelier/shared';
import type { BrushProperties } from '../engine/BrushRenderer';
import { BRUSH_TOOL_DEFAULTS, giveStartBrush, type BrushToolId } from '../engine/brushToolSettings';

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
      ...(props.stabilizerConfig ? { stabilizerConfig: { ...props.stabilizerConfig } } : {}),
      ...(props.engineV3 ? { engineV3: JSON.parse(JSON.stringify(props.engineV3)) } : {}),
    },
    tipDataUrl: customBrushUrl,
    tipUrls: tipUrls ? [...tipUrls] : undefined,
    textureDataUrl: customTextureUrl ?? null,
    dualTipDataUrl: dualTipUrl ?? null,
  };
}

/** The brush tool a library brush belongs to */
export function brushToolForPreset(preset: AtelierBrushPreset): BrushToolId {
  return preset.properties.isEraser ? 'eraser' : preset.properties.brushType === 'pencil' ? 'pencil' : 'brush';
}

/** The brush a new painter starts with: 俐落勾線筆 */
export const START_BRUSH_ID = 'preset_csp_gpen';

export function offerStartBrush() {
  const preset = DEFAULT_COMMUNITY_PRESETS.find((item) => item.id === START_BRUSH_ID);
  if (preset) giveStartBrush(preset.id, () => brushPropsFromPreset(preset, { color: '#000000', secondaryColor: '#FFFFFF' }));
}

/**
 * What picking a library brush sets on its tool: the tool defaults, then everything the brush stores
 * (the inverse of brushPresetFromProps), keeping the colours the painter already has.
 */
export function brushPropsFromPreset(
  preset: AtelierBrushPreset,
  colors: Pick<BrushProperties, 'color' | 'secondaryColor'>,
): BrushProperties {
  const tool = brushToolForPreset(preset);
  const presetTips = Array.isArray(preset.tipUrls) ? preset.tipUrls : preset.properties.tipUrls;
  const tipUrls = Array.isArray(presetTips)
    ? presetTips.filter((url) => typeof url === 'string' && url.trim().length > 0)
    : [];
  return {
    ...BRUSH_TOOL_DEFAULTS[tool],
    ...(preset.properties as Partial<BrushProperties>),
    spacing: preset.properties.spacing ?? MIN_BRUSH_SPACING,
    color: colors.color,
    secondaryColor: colors.secondaryColor,
    brushType: (preset.properties.brushType as BrushProperties['brushType']) || 'brush',
    pressureCurve: (preset.properties.pressureCurve as BrushProperties['pressureCurve']) || 'linear',
    paintAmount: preset.properties.paintAmount ?? 0.8,
    customBrushUrl: preset.tipDataUrl || null,
    customTextureUrl: preset.textureDataUrl ?? preset.properties.customTextureUrl ?? null,
    dualTipUrl: preset.dualTipDataUrl ?? preset.properties.dualTipUrl ?? null,
    tipUrls,
    colorDynamics: preset.properties.colorDynamics ? { ...preset.properties.colorDynamics } : undefined,
    ...(preset.properties.stabilizerConfig ? { stabilizerConfig: { ...preset.properties.stabilizerConfig } } : {}),
    ...(preset.properties.engineV3 ? { engineV3: JSON.parse(JSON.stringify(preset.properties.engineV3)) } : {}),
  } as BrushProperties;
}
