import React, { useMemo, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { adjustmentKeysOutOfSync, type LayerModel } from '@atelier/shared';
import { AtelierModal, modalButton } from '../AtelierModal';
import { useI18n } from '../../context/I18nContext';

interface Props {
  layers: readonly LayerModel[];
  canChange: (layer: LayerModel) => boolean;
  /** keepKeys: the keys win (the older version's value goes); otherwise the keys are deleted */
  onResolve: (layer: LayerModel, keepKeys: boolean) => void;
}

const promptKey = (layer: LayerModel) => `${layer.id}|${JSON.stringify(layer.meta?.adjustment ?? null)}`;

/**
 * An older version (which knows nothing of adjustment keys) changed a keyed adjustment layer:
 * asks once per change which one to keep. Until then the keys drive the picture.
 */
export const AdjustmentKeysSyncPrompt: React.FC<Props> = ({ layers, canChange, onResolve }) => {
  const { t } = useI18n();
  const tr = t.layers.adjustment;
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const layer = useMemo(() => layers.find((l) => l.layerType === 'adjustment' && adjustmentKeysOutOfSync(l.meta)
    && canChange(l) && !dismissed.has(promptKey(l))) ?? null, [layers, canChange, dismissed]);
  if (!layer) return null;
  const dismiss = () => setDismissed((prev) => new Set(prev).add(promptKey(layer)));
  return (
    <AtelierModal title={tr.outOfSyncTitle} icon={<AlertTriangle className="h-4 w-4 text-amber-400" />} width="md" onClose={dismiss}
      footer={<>
        <button type="button" data-testid="adjustment-sync-keep-edit" className={modalButton.secondary}
          onClick={() => { dismiss(); onResolve(layer, false); }}>{tr.outOfSyncKeepEdit}</button>
        <button type="button" data-testid="adjustment-sync-keep-keys" className={modalButton.primary}
          onClick={() => { dismiss(); onResolve(layer, true); }}>{tr.outOfSyncKeepKeys}</button>
      </>}>
      <p className="text-sm text-neutral-300" data-testid="adjustment-sync-prompt">{tr.outOfSyncBody.replace('{name}', layer.name)}</p>
    </AtelierModal>
  );
};
