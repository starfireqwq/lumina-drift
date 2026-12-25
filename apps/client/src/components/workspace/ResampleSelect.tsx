import React, { useState } from 'react';
import { RESAMPLE_KINDS } from '@atelier/shared';
import { useI18n } from '../../context/I18nContext';
import { chooseResample, resampleChoice } from '../../engine/resample';
import { BarSelect } from './CanvasActionBar';

/** How the pixels are weighed when the transform is applied */
export const ResampleSelect: React.FC<{ tool: 'transform' | 'warp' }> = ({ tool }) => {
  const { t } = useI18n();
  const [kind, setKind] = useState(() => resampleChoice(tool));
  const names = { cubic: t.transformPlus.resampleCubic, sharp: t.transformPlus.resampleSharp, linear: t.transformPlus.resampleLinear, nearest: t.transformPlus.resampleNearest };
  return (
    <span title={t.transformPlus.resampleHint} data-testid={`resample-${tool}`} className="flex">
      <BarSelect label={t.transformPlus.resample} value={kind} options={RESAMPLE_KINDS.map((id) => ({ id, label: names[id] }))}
        onChange={(next) => { chooseResample(tool, next); setKind(next); }} />
    </span>
  );
};
